/** Provider-agnostic chat types (OpenAI-compatible shape, camelCase internally). */

export type Role = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: Role;
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens: number;
}

export interface ChatRequest {
  messages: ChatMessage[];
  tools?: ToolSchema[];
  temperature: number;
  maxTokens: number;
  signal?: AbortSignal;
  model?: string;
}

export interface RateLimitInfo {
  retryAfterSeconds?: number;
  message: string;
}

export interface StreamHandlers {
  onText?: (delta: string) => void;
  onReasoning?: (delta: string) => void;
  onToolCallStart?: (name: string, index: number) => void;
  onUsage?: (usage: Usage) => void;
  onRateLimit?: (info: RateLimitInfo) => void;
}

export interface ChatResult {
  message: ChatMessage;
  usage: Usage;
  finishReason: string;
  model: string;
}

export interface ListModelsResult {
  models: Array<{ id: string; contextWindow?: number }>;
}

export interface Provider {
  readonly name: string;
  readonly model: string;
  stream(request: ChatRequest, handlers?: StreamHandlers): Promise<ChatResult>;
  listModels(signal?: AbortSignal): Promise<ListModelsResult>;
}

export const EMPTY_USAGE: Usage = {
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
  cachedTokens: 0,
};
