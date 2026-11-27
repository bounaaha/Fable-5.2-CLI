import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { runAgentTurn, type ToolEndEvent, type ToolStartEvent } from '../src/core/agent.js';
import { createToolRegistry } from '../src/tools/index.js';
import type { ChatRequest, ChatResult, Provider, StreamHandlers, ToolCall } from '../src/providers/types.js';
import { tempDir, removeDir, makeContext } from './helpers.js';
import type { ToolContext } from '../src/tools/types.js';
import type { FableConfig } from '../src/config/schema.js';
import { testConfig } from './helpers.js';

type Step = (request: ChatRequest, handlers: StreamHandlers) => ChatResult;

class ScriptedProvider implements Provider {
  readonly name = 'fake';
  readonly model = 'fake-model';
  readonly requests: ChatRequest[] = [];
  private index = 0;
  constructor(private readonly steps: Step[]) {}

  async stream(request: ChatRequest, handlers: StreamHandlers = {}): Promise<ChatResult> {
    this.requests.push(request);
    const step = this.steps[Math.min(this.index, this.steps.length - 1)]!;
    this.index += 1;
    return step(request, handlers);
  }

  async listModels(): Promise<{ models: Array<{ id: string }> }> {
    return { models: [] };
  }
}

function textResult(text: string, usage = { promptTokens: 10, completionTokens: 5, totalTokens: 15, cachedTokens: 0 }): ChatResult {
  return {
    message: { role: 'assistant', content: text },
    usage,
    finishReason: 'stop',
    model: 'fake-model',
  };
}

function toolResult(call: ToolCall, text: string | null = null): ChatResult {
  return {
    message: { role: 'assistant', content: text, tool_calls: [call] },
    usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, cachedTokens: 0 },
    finishReason: 'tool_calls',
    model: 'fake-model',
  };
}

let dir = '';
let ctx: ToolContext;
let config: FableConfig;

beforeEach(async () => {
  dir = await tempDir('fable-agent-');
  ctx = await makeContext(dir);
  config = testConfig({ maxSteps: 8 });
});

afterEach(async () => {
  await removeDir(dir);
});

describe('agent loop', () => {
  it('executes a real tool call and then answers', async () => {
    const call: ToolCall = {
      id: 'call_1',
      type: 'function',
      function: { name: 'write_file', arguments: JSON.stringify({ path: 'hello.txt', content: 'hi there' }) },
    };
    const provider = new ScriptedProvider([
      (_request, handlers) => {
        handlers.onText?.('Writing…');
        return toolResult(call);
      },
      (_request, handlers) => {
        handlers.onText?.('Done.');
        return textResult('Done.');
      },
    ]);

    const toolStarts: ToolStartEvent[] = [];
    const toolEnds: ToolEndEvent[] = [];
    const deltas: string[] = [];
    const usageEvents: number[] = [];

    const result = await runAgentTurn({
      provider,
      registry: createToolRegistry({ includeDelegate: false }),
      config,
      systemPrompt: 'You are a test agent.',
      messages: [{ role: 'user', content: 'Create hello.txt' }],
      signal: new AbortController().signal,
      toolContext: ctx,
      events: {
        onTextDelta: (delta) => deltas.push(delta),
        onAssistantStart: () => undefined,
        onAssistantEnd: () => undefined,
        onToolStart: (event) => toolStarts.push(event),
        onToolEnd: (event) => toolEnds.push(event),
        onUsage: (_usage, model) => {
          expect(model).toBe('fake-model');
          usageEvents.push(1);
        },
      },
    });

    expect(result.error).toBeUndefined();
    expect(result.steps).toBe(2);
    expect(await fs.readFile(path.join(dir, 'hello.txt'), 'utf8')).toBe('hi there');
    expect(result.finalText).toBe('Done.');
    expect(deltas.join('')).toBe('Writing…Done.');
    expect(result.messages.map((message) => message.role)).toEqual(['assistant', 'tool', 'assistant']);
    expect(result.messages[1]?.tool_call_id).toBe('call_1');
    expect(toolStarts).toHaveLength(1);
    expect(toolStarts[0]?.summary).toBe('Write hello.txt');
    expect(toolEnds[0]?.ok).toBe(true);
    expect(usageEvents).toHaveLength(2);
    expect(result.usage.totalTokens).toBe(30);
    expect(provider.requests[0]?.tools?.some((tool) => tool.name === 'write_file')).toBe(true);
    expect(provider.requests[0]?.messages[0]?.role).toBe('system');
  });

  it('stops identical repeated tool calls', async () => {
    const call: ToolCall = {
      id: 'call_same',
      type: 'function',
      function: { name: 'list_files', arguments: '{}' },
    };
    const provider = new ScriptedProvider([() => toolResult(call)]);
    const result = await runAgentTurn({
      provider,
      registry: createToolRegistry({ includeDelegate: false }),
      config: testConfig({ maxSteps: 5 }),
      systemPrompt: 'test',
      messages: [{ role: 'user', content: 'loop' }],
      signal: new AbortController().signal,
      toolContext: ctx,
      events: {
        onTextDelta: () => undefined,
        onAssistantEnd: () => undefined,
        onToolStart: () => undefined,
        onToolEnd: () => undefined,
        onUsage: () => undefined,
      },
    });
    const toolOutputs = result.messages.filter((message) => message.role === 'tool').map((message) => message.content ?? '');
    expect(toolOutputs.some((output) => /already called/i.test(output))).toBe(true);
  });

  it('reports an unknown tool without crashing', async () => {
    const call: ToolCall = {
      id: 'call_bad',
      type: 'function',
      function: { name: 'not_a_tool', arguments: '{}' },
    };
    const provider = new ScriptedProvider([() => toolResult(call), () => textResult('recovered')]);
    const result = await runAgentTurn({
      provider,
      registry: createToolRegistry({ includeDelegate: false }),
      config,
      systemPrompt: 'test',
      messages: [{ role: 'user', content: 'go' }],
      signal: new AbortController().signal,
      toolContext: ctx,
      events: {
        onTextDelta: () => undefined,
        onAssistantEnd: () => undefined,
        onToolStart: () => undefined,
        onToolEnd: () => undefined,
        onUsage: () => undefined,
      },
    });
    const toolMessage = result.messages.find((message) => message.role === 'tool');
    expect(toolMessage?.content).toMatch(/Unknown tool "not_a_tool"/);
    expect(result.finalText).toBe('recovered');
  });

  it('returns a classified error when the provider fails', async () => {
    const provider = new ScriptedProvider([
      () => {
        throw new Error('network exploded');
      },
    ]);
    const errors: string[] = [];
    const result = await runAgentTurn({
      provider,
      registry: createToolRegistry({ includeDelegate: false }),
      config,
      systemPrompt: 'test',
      messages: [{ role: 'user', content: 'go' }],
      signal: new AbortController().signal,
      toolContext: ctx,
      events: {
        onTextDelta: () => undefined,
        onAssistantEnd: () => undefined,
        onToolStart: () => undefined,
        onToolEnd: () => undefined,
        onUsage: () => undefined,
        onError: (message) => errors.push(message),
      },
    });
    expect(result.error).toMatch(/network exploded/);
    expect(errors[0]).toMatch(/network exploded/);
  });

  it('respects an aborted signal before making a request', async () => {
    const controller = new AbortController();
    controller.abort();
    const provider = new ScriptedProvider([() => textResult('never')]);
    const result = await runAgentTurn({
      provider,
      registry: createToolRegistry({ includeDelegate: false }),
      config,
      systemPrompt: 'test',
      messages: [{ role: 'user', content: 'go' }],
      signal: controller.signal,
      toolContext: ctx,
      events: {
        onTextDelta: () => undefined,
        onAssistantEnd: () => undefined,
        onToolStart: () => undefined,
        onToolEnd: () => undefined,
        onUsage: () => undefined,
      },
    });
    expect(result.aborted).toBe(true);
    expect(provider.requests).toHaveLength(0);
  });

  it('reports a denied tool to the model instead of executing it', async () => {
    const readonlyCtx = await makeContext(dir, { mode: 'readonly' });
    const call: ToolCall = {
      id: 'call_write',
      type: 'function',
      function: { name: 'write_file', arguments: JSON.stringify({ path: 'nope.txt', content: 'x' }) },
    };
    const provider = new ScriptedProvider([() => toolResult(call), () => textResult('denied')]);
    const result = await runAgentTurn({
      provider,
      registry: createToolRegistry({ includeDelegate: false }),
      config,
      systemPrompt: 'test',
      messages: [{ role: 'user', content: 'write' }],
      signal: new AbortController().signal,
      toolContext: readonlyCtx,
      events: {
        onTextDelta: () => undefined,
        onAssistantEnd: () => undefined,
        onToolStart: () => undefined,
        onToolEnd: () => undefined,
        onUsage: () => undefined,
      },
    });
    const toolMessage = result.messages.find((message) => message.role === 'tool');
    expect(toolMessage?.content).toMatch(/Permission denied/i);
    expect(await fs.readdir(dir)).toHaveLength(0);
  });
});
