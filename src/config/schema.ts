import { z } from 'zod';

export const PERMISSION_MODES = ['readonly', 'ask', 'autonomous'] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

export const THEME_NAMES = ['orange', 'amber', 'mono'] as const;
export type ThemeName = (typeof THEME_NAMES)[number];

export const costRatesSchema = z.object({
  /** USD per 1M input tokens. */
  input: z.number().min(0).default(0.15),
  /** USD per 1M output tokens. */
  output: z.number().min(0).default(0.6),
  /** USD per 1M cached input tokens. */
  cachedInput: z.number().min(0).default(0.075),
});

export const configSchema = z.object({
  model: z.string().min(1).default('openai/gpt-oss-120b'),
  baseUrl: z.string().url().default('https://api.groq.com/openai/v1'),
  temperature: z.number().min(0).max(2).default(0.2),
  maxTokens: z.number().int().min(256).max(65_536).default(8192),
  maxSteps: z.number().int().min(1).max(100).default(40),
  contextWindow: z.number().int().min(8192).max(1_048_576).default(131_072),
  permissions: z.enum(PERMISSION_MODES).default('ask'),
  requestTimeoutMs: z.number().int().min(10_000).max(600_000).default(180_000),
  commandTimeoutMs: z.number().int().min(5_000).max(900_000).default(120_000),
  maxRetries: z.number().int().min(0).max(6).default(3),
  theme: z.enum(THEME_NAMES).default('orange'),
  costRates: costRatesSchema.default({ input: 0.15, output: 0.6, cachedInput: 0.075 }),
  telemetry: z.boolean().default(false),
});

export type FableConfig = z.infer<typeof configSchema>;

/** Config files may contain a subset of fields. */
export const partialConfigSchema = configSchema.partial().strict();

export const KNOWN_MODELS = [
  { id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B', note: 'default · strong tool use' },
  { id: 'openai/gpt-oss-20b', label: 'GPT-OSS 20B', note: 'faster · lighter' },
  { id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B', note: 'versatile' },
  { id: 'llama-3.1-8b-instant', label: 'Llama 3.1 8B', note: 'very fast' },
  { id: 'qwen/qwen3-32b', label: 'Qwen3 32B', note: 'reasoning' },
  { id: 'moonshotai/kimi-k2-instruct-0905', label: 'Kimi K2', note: 'agentic' },
  { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash', note: 'google · fast' },
  { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro', note: 'google · reasoning' },
  { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', note: 'google · fast' },
  { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', note: 'google · reasoning' },
] as const;

export const MODEL_CONTEXT_WINDOWS: Record<string, number> = {
  'openai/gpt-oss-120b': 131_072,
  'openai/gpt-oss-20b': 131_072,
  'llama-3.3-70b-versatile': 131_072,
  'llama-3.1-8b-instant': 131_072,
  'qwen/qwen3-32b': 131_072,
  'moonshotai/kimi-k2-instruct-0905': 262_144,
  'gemini-3-flash-preview': 1_048_576,
  'gemini-3.1-pro-preview': 1_048_576,
  'gemini-2.5-flash': 1_048_576,
  'gemini-2.5-pro': 2_097_152,
};
