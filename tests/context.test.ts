import { describe, it, expect } from 'vitest';
import { fitMessages, messagesTokens, messageTokens } from '../src/core/context.js';
import type { ChatMessage } from '../src/providers/types.js';

const system: ChatMessage = { role: 'system', content: 'You are FABLE.' };

describe('context fitting', () => {
  it('keeps short conversations untouched', () => {
    const history: ChatMessage[] = [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ];
    const result = fitMessages(system, history, { contextWindow: 131_072, maxOutputTokens: 8192 });
    expect(result.trimmed).toBe(false);
    expect(result.dropped).toBe(0);
    expect(result.messages).toHaveLength(2);
  });

  it('drops older turns when the window is too small', () => {
    const history: ChatMessage[] = [];
    for (let index = 0; index < 40; index++) {
      history.push({ role: 'user', content: `question ${index} ${'x'.repeat(400)}` });
      history.push({ role: 'assistant', content: `answer ${index} ${'y'.repeat(400)}` });
    }
    history.push({ role: 'user', content: 'final question' });

    const result = fitMessages(system, history, { contextWindow: 4096, maxOutputTokens: 1024 });
    expect(result.trimmed).toBe(true);
    expect(result.dropped).toBeGreaterThan(0);
    expect(result.messages.at(-1)?.content).toBe('final question');
    expect(messagesTokens(result.messages)).toBeLessThanOrEqual(result.budget + 4000);
  });

  it('clips oversized tool output before dropping messages', () => {
    const history: ChatMessage[] = [
      { role: 'user', content: 'read the log' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'c1', content: 'z'.repeat(200_000) },
      { role: 'assistant', content: 'done' },
      { role: 'user', content: 'next' },
    ];
    const result = fitMessages(system, history, { contextWindow: 32_000, maxOutputTokens: 4000 });
    const tool = result.messages.find((message) => message.role === 'tool');
    expect((tool?.content ?? '').length).toBeLessThan(40_000);
    expect(result.messages.at(-1)?.content).toBe('next');
  });

  it('counts tokens for tool calls and names', () => {
    const plain = messageTokens({ role: 'user', content: 'hello' });
    const call = messageTokens({
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'c', type: 'function', function: { name: 'write_file', arguments: '{"path":"a.txt"}' } }],
    });
    expect(plain).toBeGreaterThan(0);
    expect(call).toBeGreaterThan(plain);
  });
});
