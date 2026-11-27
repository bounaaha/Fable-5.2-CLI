import type { ChatMessage } from '../providers/types.js';
import { estimateTokens, truncate } from '../utils/text.js';

export interface FitOptions {
  contextWindow: number;
  maxOutputTokens: number;
  reserveTokens?: number;
}

export interface FitResult {
  messages: ChatMessage[];
  dropped: number;
  estimatedTokens: number;
  budget: number;
  trimmed: boolean;
}

const MAX_TOOL_CHARS = 12_000;
const AGGRESSIVE_TOOL_CHARS = 2_500;

export function messageTokens(message: ChatMessage): number {
  let total = 4;
  if (message.content) total += estimateTokens(message.content);
  if (message.tool_calls) {
    for (const call of message.tool_calls) {
      total += estimateTokens(call.function.name) + estimateTokens(call.function.arguments) + 8;
    }
  }
  if (message.name) total += 2;
  return total;
}

export function messagesTokens(messages: ChatMessage[]): number {
  return messages.reduce((sum, message) => sum + messageTokens(message), 0);
}

/**
 * Fits the conversation into the model's context window.
 * The system prompt and the most recent user turn are always preserved.
 * Tool exchanges are kept intact; oversized tool output is shortened first.
 */
export function fitMessages(
  system: ChatMessage,
  history: ChatMessage[],
  options: FitOptions,
): FitResult {
  const reserve = options.reserveTokens ?? 1200;
  const budget = Math.max(2048, options.contextWindow - options.maxOutputTokens - reserve);

  const capped = history.map((message) =>
    message.role === 'tool' && message.content
      ? { ...message, content: truncate(message.content, MAX_TOOL_CHARS, '\n…[tool output clipped]') }
      : message,
  );

  let total = messageTokens(system) + messagesTokens(capped);
  if (total <= budget) {
    return { messages: capped, dropped: 0, estimatedTokens: total, budget, trimmed: false };
  }

  const groups = groupTurns(capped);
  const kept: ChatMessage[][] = [];
  let used = messageTokens(system);
  let dropped = 0;

  for (let index = groups.length - 1; index >= 0; index--) {
    const group = groups[index]!;
    const groupTokens = messagesTokens(group);
    const isLast = kept.length === 0;
    if (used + groupTokens <= budget || isLast) {
      kept.unshift(group);
      used += groupTokens;
    } else {
      dropped += group.length;
    }
  }

  let selected = kept.flat();

  // If the newest turn alone is still too large, shrink tool payloads and the
  // user message so the model can at least respond usefully.
  if (messagesTokens(selected) + messageTokens(system) > budget) {
    selected = selected.map((message) => {
      if (message.role === 'tool' && message.content) {
        return { ...message, content: truncate(message.content, AGGRESSIVE_TOOL_CHARS, '\n…[clipped]') };
      }
      return message;
    });
  }
  if (messagesTokens(selected) + messageTokens(system) > budget) {
    selected = selected.map((message, index) => {
      if (message.role === 'user' && message.content && index === selected.length - 1) {
        const room = Math.max(500, budget - messageTokens(system) - 200);
        return { ...message, content: truncate(message.content, room * 3, '\n…[request clipped]') };
      }
      return message;
    });
  }

  total = messageTokens(system) + messagesTokens(selected);
  return {
    messages: selected,
    dropped,
    estimatedTokens: total,
    budget,
    trimmed: dropped > 0,
  };
}

/** Splits history at user-message boundaries so tool exchanges stay paired. */
export function groupTurns(history: ChatMessage[]): ChatMessage[][] {
  const groups: ChatMessage[][] = [];
  let current: ChatMessage[] = [];
  for (const message of history) {
    if (message.role === 'user' && current.length > 0) {
      groups.push(current);
      current = [];
    }
    current.push(message);
  }
  if (current.length > 0) groups.push(current);

  // Drop leading assistant/tool fragments that lost their user turn.
  if (groups.length > 0 && groups[0]!.length > 0 && groups[0]![0]!.role !== 'user') {
    const firstUserIndex = groups[0]!.findIndex((m) => m.role === 'user');
    if (firstUserIndex > 0) groups[0] = groups[0]!.slice(firstUserIndex);
  }
  return groups.filter((g) => g.length > 0);
}

/** Renders history as plain text for summarization. */
export function renderConversation(messages: ChatMessage[], maxChars = 60_000): string {
  const parts: string[] = [];
  for (const message of messages) {
    if (message.role === 'system') continue;
    if (message.role === 'user') {
      parts.push(`USER:\n${message.content ?? ''}`);
    } else if (message.role === 'assistant') {
      const tools = message.tool_calls?.map((c) => `${c.function.name}(${c.function.arguments})`).join('\n') ?? '';
      parts.push(`FABLE:\n${message.content ?? ''}${tools ? `\n[tool calls]\n${tools}` : ''}`);
    } else if (message.role === 'tool') {
      parts.push(`TOOL RESULT (${message.name ?? 'tool'}):\n${message.content ?? ''}`);
    }
  }
  return truncate(parts.join('\n\n'), maxChars, '\n…[transcript truncated]');
}
