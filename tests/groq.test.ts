import { describe, it, expect, afterEach, vi } from 'vitest';
import { GroqProvider, GroqError } from '../src/providers/groq.js';

const API_KEY = 'gsk_test_key_for_unit_tests_only';

function sseResponse(frames: string[], status = 200): Response {
  const payload = frames.map((frame) => `data: ${frame}\n\n`).join('');
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(payload));
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function provider(overrides: { maxRetries?: number } = {}): GroqProvider {
  return new GroqProvider({
    apiKey: API_KEY,
    baseUrl: 'https://example.invalid/v1',
    model: 'openai/gpt-oss-120b',
    maxRetries: overrides.maxRetries ?? 0,
    timeoutMs: 10_000,
  });
}

const request = {
  messages: [{ role: 'user' as const, content: 'Hello' }],
  temperature: 0.2,
  maxTokens: 100,
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Groq streaming client', () => {
  it('streams text deltas and usage', async () => {
    const deltas: string[] = [];
    const usages: number[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        sseResponse([
          JSON.stringify({ choices: [{ delta: { content: 'Hello' } }] }),
          JSON.stringify({ choices: [{ delta: { content: ', world' } }] }),
          JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
          JSON.stringify({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10, prompt_tokens_details: { cached_tokens: 2 } } }),
          '[DONE]',
        ]),
      ),
    );

    const result = await provider().stream(request, {
      onText: (delta) => deltas.push(delta),
      onUsage: (usage) => usages.push(usage.totalTokens),
    });

    expect(deltas.join('')).toBe('Hello, world');
    expect(result.message.content).toBe('Hello, world');
    expect(result.message.tool_calls).toBeUndefined();
    expect(result.finishReason).toBe('stop');
    expect(result.usage.totalTokens).toBe(10);
    expect(result.usage.cachedTokens).toBe(2);
    expect(usages).toEqual([10]);
  });

  it('reassembles streamed tool-call fragments', async () => {
    const starts: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        sseResponse([
          JSON.stringify({
            choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"pa' } }] } }],
          }),
          JSON.stringify({
            choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a.txt"}' } }] } }],
          }),
          JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
        ]),
      ),
    );

    const result = await provider().stream(request, { onToolCallStart: (name) => starts.push(name) });
    expect(starts).toEqual(['read_file']);
    expect(result.message.tool_calls).toHaveLength(1);
    expect(result.message.tool_calls?.[0]?.id).toBe('call_1');
    expect(result.message.tool_calls?.[0]?.function.name).toBe('read_file');
    expect(result.message.tool_calls?.[0]?.function.arguments).toBe('{"path":"a.txt"}');
    expect(result.finishReason).toBe('tool_calls');
  });

  it('sends the API key as a bearer token and never in the body', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })]),
    );
    vi.stubGlobal('fetch', fetchMock);
    await provider().stream(request);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://example.invalid/v1/chat/completions');
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${API_KEY}`);
    expect(String(init.body)).not.toContain(API_KEY);
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.stream).toBe(true);
    expect(body.model).toBe('openai/gpt-oss-120b');
  });

  it('classifies authentication failures', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: { message: 'Invalid API Key' } }), { status: 401 })),
    );
    await expect(provider().stream(request)).rejects.toMatchObject({ kind: 'auth', status: 401 });
  });

  it('retries rate limits with Retry-After', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'rate limited' } }), {
          status: 429,
          headers: { 'retry-after': '0' },
        }),
      )
      .mockResolvedValueOnce(
        sseResponse([JSON.stringify({ choices: [{ delta: { content: 'after retry' }, finish_reason: 'stop' }] })]),
      );
    vi.stubGlobal('fetch', fetchMock);

    const attempts: number[] = [];
    const result = await provider({ maxRetries: 1 }).stream(request, {
      onRateLimit: (info) => attempts.push(info.retryAfterSeconds ?? -1),
    });
    expect(result.message.content).toBe('after retry');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(attempts).toEqual([0]);
  });

  it('does not retry authentication errors', async () => {
    const fetchMock = vi.fn(async () => new Response('nope', { status: 403 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(provider({ maxRetries: 3 }).stream(request)).rejects.toBeInstanceOf(GroqError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('skips malformed SSE frames and still completes', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        sseResponse([
          'this is not json',
          JSON.stringify({ choices: [{ delta: { content: 'survived' }, finish_reason: 'stop' }] }),
        ]),
      ),
    );
    const result = await provider().stream(request);
    expect(result.message.content).toBe('survived');
  });

  it('raises a helpful error for an empty response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => sseResponse([JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })])),
    );
    await expect(provider().stream(request)).rejects.toMatchObject({ kind: 'server' });
  });

  it('lists models from the API', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ data: [{ id: 'openai/gpt-oss-120b', context_window: 131072 }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    const models = await provider().listModels();
    expect(models.models).toEqual([{ id: 'openai/gpt-oss-120b', contextWindow: 131072 }]);
  });
});
