import type { ChatMessage, Provider, Usage, ToolCall } from '../providers/types.js';
import type { FableConfig } from '../config/schema.js';
import type { ToolRegistry } from '../tools/registry.js';
import type { ToolRunResult, ToolContext, PlanStep } from '../tools/types.js';
import type { Risk } from '../security/permissions.js';
import { fitMessages, messagesTokens } from './context.js';
import { GroqError } from '../providers/groq.js';
import { EMPTY_USAGE } from '../providers/types.js';
import { oneLine, truncate } from '../utils/text.js';
import { debugLog } from '../utils/logger.js';

export interface ToolStartEvent {
  id: string;
  name: string;
  summary: string;
  risk: Risk;
  detail?: string;
  argsPreview?: string;
}

export interface ToolEndEvent {
  id: string;
  name: string;
  summary: string;
  ok: boolean;
  denied: boolean;
  durationMs: number;
  output: string;
  meta?: ToolRunResult['meta'];
}

export interface TurnEvents {
  onAssistantStart?: (label?: string) => void;
  onTextDelta: (delta: string) => void;
  onAssistantEnd: (text: string, info: { toolCalls: number; aborted?: boolean }) => void;
  onToolStart: (event: ToolStartEvent) => void;
  onToolEnd: (event: ToolEndEvent) => void;
  onUsage: (usage: Usage, model: string) => void;
  onNotice?: (message: string, level?: 'info' | 'success' | 'warn' | 'error') => void;
  onPlan?: (steps: PlanStep[]) => void;
  onError?: (message: string) => void;
  onReasoning?: (delta: string) => void;
}

export interface AgentRunOptions {
  provider: Provider;
  registry: ToolRegistry;
  config: FableConfig;
  systemPrompt: string;
  /** Conversation without the system message. Not mutated. */
  messages: ChatMessage[];
  signal: AbortSignal;
  events: TurnEvents;
  toolContext: ToolContext;
  maxSteps?: number;
  label?: string;
}

export interface AgentRunResult {
  /** Messages produced by this run (assistant + tool), in order. */
  messages: ChatMessage[];
  finalText: string;
  usage: Usage;
  steps: number;
  aborted: boolean;
  error?: string;
  contextTrimmed: boolean;
}

const MAX_IDENTICAL_CALLS = 2;

export async function runAgentTurn(options: AgentRunOptions): Promise<AgentRunResult> {
  const { provider, registry, config, systemPrompt, events, signal } = options;
  const maxSteps = options.maxSteps ?? config.maxSteps;
  const system: ChatMessage = { role: 'system', content: systemPrompt };
  const working: ChatMessage[] = [...options.messages];
  const produced: ChatMessage[] = [];
  let usage: Usage = { ...EMPTY_USAGE };
  let finalText = '';
  let steps = 0;
  let aborted = false;
  let error: string | undefined;
  let contextTrimmed = false;
  const callCounts = new Map<string, number>();

  for (steps = 1; steps <= maxSteps; steps++) {
    if (signal.aborted) {
      aborted = true;
      break;
    }

    const fitted = fitMessages(system, working, {
      contextWindow: config.contextWindow,
      maxOutputTokens: config.maxTokens,
    });
    if (fitted.trimmed) {
      contextTrimmed = true;
      events.onNotice?.(
        `Context trimmed: ${fitted.dropped} older messages omitted to fit the model window.`,
        'warn',
      );
    }

    events.onAssistantStart?.(options.label);
    let streamed = '';

    let result;
    try {
      result = await provider.stream(
        {
          messages: [system, ...fitted.messages],
          tools: registry.schemas(),
          temperature: config.temperature,
          maxTokens: config.maxTokens,
          signal,
        },
        {
          onText: (delta) => {
            streamed += delta;
            events.onTextDelta(delta);
          },
          onReasoning: (delta) => events.onReasoning?.(delta),
        },
      );
    } catch (err) {
      if (signal.aborted || (err instanceof GroqError && err.kind === 'aborted')) {
        aborted = true;
        events.onAssistantEnd(streamed, { toolCalls: 0, aborted: true });
        break;
      }
      const message = err instanceof Error ? err.message : String(err);
      debugLog('agent', 'provider error', { message });
      if (streamed) events.onAssistantEnd(streamed, { toolCalls: 0 });
      events.onError?.(message);
      error = message;
      break;
    }

    usage = addUsage(usage, result.usage);
    events.onUsage(result.usage, result.model);

    const assistantMessage: ChatMessage = {
      ...result.message,
      role: 'assistant',
    };
    working.push(assistantMessage);
    produced.push(assistantMessage);

    const toolCalls = assistantMessage.tool_calls ?? [];
    const text = assistantMessage.content ?? '';
    if (text.trim()) finalText = text;
    events.onAssistantEnd(streamed || text, {
      toolCalls: toolCalls.length,
      ...(signal.aborted ? { aborted: true } : {}),
    });

    if (toolCalls.length === 0 || signal.aborted) {
      if (signal.aborted) aborted = true;
      break;
    }

    for (const call of toolCalls) {
      if (signal.aborted) {
        aborted = true;
        break;
      }
      const toolMessage = await executeToolCall(call, {
        registry,
        toolContext: options.toolContext,
        events,
        signal,
        callCounts,
        config,
      });
      working.push(toolMessage);
      produced.push(toolMessage);
    }

    if (aborted) break;
    if (steps === maxSteps) {
      events.onNotice?.(`Reached the ${maxSteps}-step limit for this turn. Send a follow-up to continue.`, 'warn');
    }
  }

  if (signal.aborted) aborted = true;
  return {
    messages: produced,
    finalText,
    usage,
    steps,
    aborted,
    error,
    contextTrimmed,
  };
}

interface ExecuteContext {
  registry: ToolRegistry;
  toolContext: ToolContext;
  events: TurnEvents;
  signal: AbortSignal;
  callCounts: Map<string, number>;
  config: FableConfig;
}

async function executeToolCall(
  call: ToolCall,
  runtime: ExecuteContext,
): Promise<ChatMessage> {
  const { registry, events } = runtime;
  const tool = registry.get(call.function.name);
  const key = `${call.function.name}:${call.function.arguments}`;
  const count = (runtime.callCounts.get(key) ?? 0) + 1;
  runtime.callCounts.set(key, count);

  let description = call.function.name;
  let risk: Risk = 'read';
  let detail: string | undefined;
  try {
    const parsed = call.function.arguments ? JSON.parse(call.function.arguments) : {};
    if (tool) {
      description = tool.action(parsed);
      risk = tool.risk;
      detail = tool.detail?.(parsed);
    }
  } catch {
    description = `${call.function.name} (unparseable arguments)`;
  }

  events.onToolStart({
    id: call.id,
    name: call.function.name,
    summary: oneLine(description, 100),
    risk,
    ...(detail ? { detail: truncate(detail, 1200) } : {}),
  });

  if (count > MAX_IDENTICAL_CALLS) {
    const output = `You already called ${call.function.name} with these exact arguments ${count - 1} times. Do not repeat it; inspect the result, try a different approach, or explain the blocker.`;
    events.onToolEnd({
      id: call.id,
      name: call.function.name,
      summary: oneLine(description, 100),
      ok: false,
      denied: false,
      durationMs: 0,
      output,
    });
    return toolMessage(call, output);
  }

  if (!tool) {
    const output = `Unknown tool "${call.function.name}". Available tools: ${registry.names().join(', ')}`;
    events.onToolEnd({
      id: call.id,
      name: call.function.name,
      summary: call.function.name,
      ok: false,
      denied: false,
      durationMs: 0,
      output,
    });
    return toolMessage(call, output);
  }

  const result = await registry.run(
    call.function.name,
    call.function.arguments || '{}',
    runtime.toolContext,
  );

  events.onToolEnd({
    id: call.id,
    name: call.function.name,
    summary: oneLine(description, 100),
    ok: result.ok,
    denied: Boolean(result.denied),
    durationMs: result.durationMs,
    output: truncate(result.output, 3000, '\n…[truncated]'),
    meta: result.meta,
  });

  if (result.meta?.plan) events.onPlan?.(result.meta.plan);
  return toolMessage(call, result.output);
}

function toolMessage(call: ToolCall, content: string): ChatMessage {
  return {
    role: 'tool',
    tool_call_id: call.id,
    name: call.function.name,
    content,
  };
}

function addUsage(a: Usage, b: Usage): Usage {
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    cachedTokens: a.cachedTokens + b.cachedTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
}

export { messagesTokens };
