import type {
  ChatMessage,
  ChatRequest,
  ChatResult,
  ListModelsResult,
  Provider,
  StreamHandlers,
  ToolCall,
  Usage,
} from './types.js';
import { debugLog } from '../utils/logger.js';
import { estimateTokens } from '../utils/text.js';
import { redactSecrets } from '../utils/redact.js';

export type GroqErrorKind =
  | 'auth'
  | 'rate_limit'
  | 'context'
  | 'network'
  | 'server'
  | 'bad_request'
  | 'aborted'
  | 'unknown';

export class GroqError extends Error {
  readonly kind: GroqErrorKind;
  readonly status?: number;
  readonly retryAfterSeconds?: number;
  readonly retryable: boolean;
  partialOutput = false;

  constructor(options: {
    message: string;
    kind: GroqErrorKind;
    status?: number;
    retryAfterSeconds?: number;
    retryable?: boolean;
  }) {
    super(options.message);
    this.name = 'GroqError';
    this.kind = options.kind;
    this.status = options.status;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.retryable = options.retryable ?? false;
  }
}

export interface GroqProviderOptions {
  apiKey: string;
  baseUrl?: string;
  model: string;
  maxRetries?: number;
  timeoutMs?: number;
  /** Display name for the provider (groq, gemini, ...). */
  name?: string;
}

/**
 * Minimal, dependency-free OpenAI-compatible streaming client tuned for Groq.
 * - SSE streaming with tool-call reassembly
 * - retries with exponential backoff for 429/5xx/network failures
 * - classified errors (auth, rate limit, context overflow)
 * - never logs the API key
 */
export class GroqProvider implements Provider {
  readonly name: string;
  readonly model: string;
  private apiKey: string;
  private baseUrl: string;
  private maxRetries: number;
  private timeoutMs: number;

  constructor(options: GroqProviderOptions) {
    if (!options.apiKey) throw new Error('GroqProvider requires an API key.');
    this.name = options.name ?? 'groq';
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? 'https://api.groq.com/openai/v1').replace(/\/+$/, '');
    this.model = options.model;
    this.maxRetries = options.maxRetries ?? 3;
    this.timeoutMs = options.timeoutMs ?? 180_000;
  }

  async stream(request: ChatRequest, handlers: StreamHandlers = {}): Promise<ChatResult> {
    const model = request.model ?? this.model;
    const body = {
      model,
      messages: request.messages.map(serializeMessage),
      ...(request.tools && request.tools.length > 0
        ? {
            tools: request.tools.map((tool) => ({
              type: 'function' as const,
              function: {
                name: tool.name,
                description: tool.description,
                parameters: tool.parameters,
              },
            })),
            tool_choice: 'auto' as const,
          }
        : {}),
      temperature: request.temperature,
      max_completion_tokens: request.maxTokens,
      stream: true,
      stream_options: { include_usage: true },
    };

    let attempt = 0;
    for (;;) {
      try {
        return await this.attemptStream(body, request, handlers, model);
      } catch (error) {
        const err = toGroqError(error);
        if (err.kind === 'aborted') throw err;
        const canRetry =
          err.retryable && !err.partialOutput && attempt < this.maxRetries;
        if (!canRetry) throw err;

        const delayMs = computeDelay(attempt, err.retryAfterSeconds);
        debugLog('groq', `retry ${attempt + 1}/${this.maxRetries} after ${delayMs}ms`, {
          kind: err.kind,
          status: err.status,
        });
        if (err.kind === 'rate_limit') {
          handlers.onRateLimit?.({
            retryAfterSeconds: err.retryAfterSeconds,
            message: err.message,
          });
        }
        await sleep(delayMs);
        attempt++;
      }
    }
  }

  private async attemptStream(
    body: Record<string, unknown>,
    request: ChatRequest,
    handlers: StreamHandlers,
    model: string,
  ): Promise<ChatResult> {
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const signal = request.signal
      ? AbortSignal.any([request.signal, timeoutSignal])
      : timeoutSignal;

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
          'User-Agent': 'fable-cli/5.2',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify(body),
        signal,
      });
    } catch (error) {
      throw this.networkError(error, request.signal, timeoutSignal);
    }

    if (!response.ok) {
      throw await this.httpError(response);
    }
    if (!response.body) {
      throw new GroqError({
        message: 'The provider returned an empty response body.',
        kind: 'server',
        retryable: true,
      });
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let reasoning = '';
    let finishReason = '';
    let usage: Usage | undefined;
    let emitted = false;
    const toolCalls = new Map<number, { id: string; name: string; arguments: string }>();

    const processData = (data: string): void => {
      if (!data || data === '[DONE]') return;
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(data) as Record<string, unknown>;
      } catch {
        debugLog('groq', 'skipped malformed SSE frame');
        return;
      }

      if (payload.error) {
        const errObj = payload.error as Record<string, unknown>;
        throw classifyMessage(
          String(errObj.message ?? 'Provider stream error'),
          typeof errObj.type === 'string' ? errObj.type : undefined,
        );
      }

      const choice = Array.isArray(payload.choices)
        ? (payload.choices[0] as Record<string, unknown> | undefined)
        : undefined;
      const delta = (choice?.delta ?? {}) as Record<string, unknown>;

      if (typeof delta.content === 'string' && delta.content.length > 0) {
        content += delta.content;
        emitted = true;
        handlers.onText?.(delta.content);
      }
      if (typeof delta.reasoning === 'string' && delta.reasoning.length > 0) {
        reasoning += delta.reasoning;
        emitted = true;
        handlers.onReasoning?.(delta.reasoning);
      }
      if (Array.isArray(delta.tool_calls)) {
        emitted = true;
        for (const raw of delta.tool_calls as Array<Record<string, unknown>>) {
          const index = typeof raw.index === 'number' ? raw.index : 0;
          const existing = toolCalls.get(index) ?? { id: '', name: '', arguments: '' };
          const fn = (raw.function ?? {}) as Record<string, unknown>;
          if (typeof raw.id === 'string' && raw.id) existing.id = raw.id;
          if (typeof fn.name === 'string' && fn.name && !existing.name) {
            existing.name = fn.name;
            handlers.onToolCallStart?.(fn.name, index);
          }
          if (typeof fn.arguments === 'string') existing.arguments += fn.arguments;
          toolCalls.set(index, existing);
        }
      }
      if (typeof choice?.finish_reason === 'string' && choice.finish_reason) {
        finishReason = choice.finish_reason;
      }
      const rawUsage =
        payload.usage ??
        (payload.x_groq && typeof payload.x_groq === 'object'
          ? (payload.x_groq as Record<string, unknown>).usage
          : undefined);
      if (rawUsage && typeof rawUsage === 'object') {
        usage = normalizeUsage(rawUsage as Record<string, unknown>);
        handlers.onUsage?.(usage);
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline: number;
        while ((newline = buffer.indexOf('\n')) !== -1) {
          const rawLine = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          const line = rawLine.replace(/\r$/, '');
          if (!line || line.startsWith(':')) continue;
          if (line.startsWith('data:')) {
            processData(line.slice(5).trimStart());
          }
        }
      }
      if (buffer.trim().startsWith('data:')) {
        processData(buffer.trim().slice(5).trimStart());
      }
    } catch (error) {
      const err = toGroqError(error);
      err.partialOutput = emitted;
      throw err;
    } finally {
      reader.releaseLock();
    }

    const assembled: ToolCall[] = [...toolCalls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([index, call]) => ({
        id: call.id || `call_${index}_${Math.random().toString(36).slice(2, 10)}`,
        type: 'function' as const,
        function: { name: call.name, arguments: call.arguments || '{}' },
      }))
      .filter((call) => call.function.name.length > 0);

    if (!finishReason) finishReason = assembled.length > 0 ? 'tool_calls' : 'stop';

    if (!usage) {
      usage = {
        promptTokens: request.messages.reduce((sum, m) => sum + estimateTokens(m.content ?? ''), 0),
        completionTokens: estimateTokens(content + reasoning),
        totalTokens: 0,
        cachedTokens: 0,
      };
      usage.totalTokens = usage.promptTokens + usage.completionTokens;
    }

    if (!content && assembled.length === 0) {
      throw new GroqError({
        message: 'The model returned an empty response. Try again or run /model to switch models.',
        kind: 'server',
        retryable: true,
      });
    }

    return {
      message: {
        role: 'assistant',
        content: content.length > 0 ? content : null,
        ...(assembled.length > 0 ? { tool_calls: assembled } : {}),
      },
      usage,
      finishReason,
      model,
    };
  }

  async listModels(signal?: AbortSignal): Promise<ListModelsResult> {
    const timeoutSignal = AbortSignal.timeout(20_000);
    const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/models`, {
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'User-Agent': 'fable-cli/5.2',
        },
        signal: combined,
      });
    } catch (error) {
      throw this.networkError(error, signal, timeoutSignal);
    }
    if (!response.ok) throw await this.httpError(response);
    const payload = (await response.json()) as {
      data?: Array<{ id?: string; context_window?: number }>;
    };
    return {
      models: (payload.data ?? [])
        .filter((m): m is { id: string; context_window?: number } => typeof m.id === 'string')
        .map((m) => ({ id: m.id, contextWindow: m.context_window })),
    };
  }

  private async httpError(response: Response): Promise<GroqError> {
    let message = `${this.name} API error (HTTP ${response.status})`;
    let code: string | undefined;
    try {
      const raw = await response.text();
      const truncated = raw.slice(0, 4096);
      try {
        const parsed = JSON.parse(truncated) as {
          error?: { message?: string; type?: string; code?: string };
        };
        if (parsed.error?.message) message = parsed.error.message;
        code = parsed.error?.type ?? parsed.error?.code;
      } catch {
        if (truncated.trim()) message = `${message}: ${truncated.trim()}`;
      }
    } catch {
      // Keep the generic message.
    }
    message = redactSecrets(message);

    const retryAfter = parseRetryAfter(response.headers.get('retry-after'));
    if (response.status === 401 || response.status === 403) {
      return new GroqError({
        message: `${message} — check that your API key is valid (${this.baseUrl}).`,
        kind: 'auth',
        status: response.status,
      });
    }
    if (response.status === 429) {
      return new GroqError({
        message: `Groq rate limit reached. ${retryAfter ? `Retry in ~${retryAfter}s. ` : ''}${message}`,
        kind: 'rate_limit',
        status: 429,
        retryAfterSeconds: retryAfter,
        retryable: true,
      });
    }
    if (
      response.status === 413 ||
      /context[_\s-]?length|too many tokens|reduce the length|maximum context/i.test(message)
    ) {
      return new GroqError({
        message: `Context window exceeded. Run /compact to summarize the conversation, or /clear to start fresh. (${message})`,
        kind: 'context',
        status: response.status,
      });
    }
    if (response.status >= 500) {
      return new GroqError({
        message: `Groq is unavailable (HTTP ${response.status}). ${message}`,
        kind: 'server',
        status: response.status,
        retryable: true,
      });
    }
    if (response.status === 404 && /model/i.test(message)) {
      return new GroqError({
        message: `Model not found on Groq. ${message} Use /model to pick an available model.`,
        kind: 'bad_request',
        status: 404,
      });
    }
    return new GroqError({
      message: `Request rejected: ${message}${code ? ` [${code}]` : ''}`,
      kind: 'bad_request',
      status: response.status,
    });
  }

  private networkError(
    error: unknown,
    external: AbortSignal | undefined,
    timeoutSignal: AbortSignal,
  ): GroqError {
    if (external?.aborted) {
      return new GroqError({ message: 'Request aborted.', kind: 'aborted' });
    }
    if (timeoutSignal.aborted) {
      return new GroqError({
        message: `Groq request timed out after ${Math.round(this.timeoutMs / 1000)}s.`,
        kind: 'network',
        retryable: true,
      });
    }
    const cause = error instanceof Error ? (error as Error & { cause?: unknown }).cause : undefined;
    const detail =
      cause instanceof Error
        ? cause.message
        : typeof cause === 'string'
          ? cause
          : error instanceof Error
            ? error.message
            : 'unknown network failure';
    return new GroqError({
      message: `Could not reach Groq at ${this.baseUrl}: ${redactSecrets(detail)}`,
      kind: 'network',
      retryable: true,
    });
  }
}

function serializeMessage(message: ChatMessage): Record<string, unknown> {
  const out: Record<string, unknown> = { role: message.role };
  if (message.content !== null && message.content !== undefined) out.content = message.content;
  if (message.tool_calls?.length) {
    out.tool_calls = message.tool_calls.map((call) => ({
      id: call.id,
      type: 'function',
      function: { name: call.function.name, arguments: call.function.arguments },
    }));
  }
  if (message.tool_call_id) out.tool_call_id = message.tool_call_id;
  if (message.name) out.name = message.name;
  return out;
}

function normalizeUsage(raw: Record<string, unknown>): Usage {
  const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  const prompt = num(raw.prompt_tokens ?? raw.input_tokens);
  const completion = num(raw.completion_tokens ?? raw.output_tokens);
  const details = raw.prompt_tokens_details as Record<string, unknown> | undefined;
  const cached = num(details?.cached_tokens ?? raw.cached_tokens ?? raw.prompt_cache_hit_tokens);
  return {
    promptTokens: prompt,
    completionTokens: completion,
    totalTokens: num(raw.total_tokens) || prompt + completion,
    cachedTokens: cached,
  };
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds, 120);
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.max(0, Math.min(120, Math.round((date - Date.now()) / 1000)));
  return undefined;
}

function computeDelay(attempt: number, retryAfter?: number): number {
  if (retryAfter !== undefined) return Math.min(retryAfter * 1000, 30_000);
  const base = Math.min(800 * 2 ** attempt, 10_000);
  return base + Math.floor(Math.random() * 350);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function classifyMessage(message: string, type?: string): GroqError {
  if (/context|too many tokens|maximum length/i.test(message)) {
    return new GroqError({ message, kind: 'context' });
  }
  if (/rate limit|tokens per minute/i.test(message)) {
    return new GroqError({ message, kind: 'rate_limit', retryable: true });
  }
  return new GroqError({ message, kind: 'server', retryable: false, ...(type ? {} : {}) });
}

export function toGroqError(error: unknown): GroqError {
  if (error instanceof GroqError) return error;
  if (error instanceof Error) {
    if (error.name === 'AbortError') {
      return new GroqError({ message: 'Request aborted.', kind: 'aborted' });
    }
    return new GroqError({
      message: redactSecrets(error.message),
      kind: 'network',
      retryable: true,
    });
  }
  return new GroqError({ message: 'Unknown provider error.', kind: 'unknown' });
}
