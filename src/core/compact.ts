import type { Provider } from '../providers/types.js';
import type { ChatMessage } from '../providers/types.js';
import { renderConversation } from './context.js';
import { buildCompactPrompt } from './prompt.js';

export interface CompactResult {
  summary: string;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number; cachedTokens: number };
}

/** Summarizes conversation history with the configured model (tool use disabled). */
export async function summarizeConversation(
  provider: Provider,
  messages: ChatMessage[],
  options: { signal?: AbortSignal; maxTokens?: number; extraInstructions?: string } = {},
): Promise<CompactResult> {
  const transcript = renderConversation(messages, 70_000);
  const instruction = options.extraInstructions?.trim();
  const result = await provider.stream(
    {
      messages: [
        { role: 'system', content: buildCompactPrompt() },
        {
          role: 'user',
          content: `${instruction ? `Additional focus: ${instruction}\n\n` : ''}Summarize this coding session transcript:\n\n${transcript}`,
        },
      ],
      temperature: 0.2,
      maxTokens: Math.min(options.maxTokens ?? 2400, 4000),
      signal: options.signal,
    },
    {},
  );
  const summary = (result.message.content ?? '').trim();
  if (!summary) throw new Error('The model returned an empty summary. Try /compact again.');
  return { summary, usage: result.usage };
}
