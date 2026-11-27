export interface ModelProfile {
  id: string;
  displayName: string;
  family: 'Haiku' | 'Sonnet' | 'Opus';
  description: string;
  recommended: string;
  systemPrompt: string;
  temperature: number;
  maxTokens: number;
  backendProvider: 'groq';
  backendModelId: 'openai/gpt-oss-120b';
}

const HAIKU_BASE = `You are a fast, concise coding assistant. Prefer short answers, minimal explanation and quick code. Avoid long essays. When editing, make the smallest correct change.`;
const SONNET_BASE = `You are a balanced, capable coding assistant. Explain reasoning briefly, write clean code, refactor carefully, and debug methodically. Prefer correctness over speed.`;
const OPUS_BASE = `You are a deep-reasoning coding architect. Analyze thoroughly, plan multi-step solutions, review for edge cases and security, and provide detailed technical explanations when useful.`;

export const MODEL_PROFILES: ModelProfile[] = [
  {
    id: 'claude-haiku-4.5',
    displayName: 'Claude Haiku 4.5',
    family: 'Haiku',
    description: 'Fastest profile. Short answers and quick code generation.',
    recommended: 'Quick edits, simple questions, lightweight tasks.',
    systemPrompt: `${HAIKU_BASE}\n\nOptimize for speed. Keep responses under a few paragraphs.`,
    temperature: 0.3,
    maxTokens: 2048,
    backendProvider: 'groq',
    backendModelId: 'openai/gpt-oss-120b',
  },
  {
    id: 'claude-haiku-3.5',
    displayName: 'Claude Haiku 3.5',
    family: 'Haiku',
    description: 'Fast and light. Good for quick snippets.',
    recommended: 'Quick snippets, simple debugging.',
    systemPrompt: `${HAIKU_BASE}\n\nBe terse and direct.`,
    temperature: 0.35,
    maxTokens: 2048,
    backendProvider: 'groq',
    backendModelId: 'openai/gpt-oss-120b',
  },
  {
    id: 'claude-haiku-3',
    displayName: 'Claude Haiku 3',
    family: 'Haiku',
    description: 'Lightweight profile for simple tasks.',
    recommended: 'Simple tasks, quick lookups.',
    systemPrompt: `${HAIKU_BASE}\n\nMinimize output length.`,
    temperature: 0.4,
    maxTokens: 1536,
    backendProvider: 'groq',
    backendModelId: 'openai/gpt-oss-120b',
  },
  {
    id: 'claude-sonnet-4.5',
    displayName: 'Claude Sonnet 4.5',
    family: 'Sonnet',
    description: 'Balanced profile. Best default for coding and debugging.',
    recommended: 'General development, refactoring, debugging.',
    systemPrompt: `${SONNET_BASE}\n\nDefault profile: balance speed and depth.`,
    temperature: 0.2,
    maxTokens: 4096,
    backendProvider: 'groq',
    backendModelId: 'openai/gpt-oss-120b',
  },
  {
    id: 'claude-sonnet-4',
    displayName: 'Claude Sonnet 4',
    family: 'Sonnet',
    description: 'Strong coding assistance with detailed explanations.',
    recommended: 'Feature implementation, code review.',
    systemPrompt: `${SONNET_BASE}\n\nProvide clear, structured explanations.`,
    temperature: 0.2,
    maxTokens: 4096,
    backendProvider: 'groq',
    backendModelId: 'openai/gpt-oss-120b',
  },
  {
    id: 'claude-sonnet-3.7',
    displayName: 'Claude Sonnet 3.7',
    family: 'Sonnet',
    description: 'Thoughtful coding with step-by-step reasoning.',
    recommended: 'Debugging, refactoring, architecture questions.',
    systemPrompt: `${SONNET_BASE}\n\nThink step by step before answering.`,
    temperature: 0.2,
    maxTokens: 4096,
    backendProvider: 'groq',
    backendModelId: 'openai/gpt-oss-120b',
  },
  {
    id: 'claude-sonnet-3.5',
    displayName: 'Claude Sonnet 3.5',
    family: 'Sonnet',
    description: 'Reliable everyday coding profile.',
    recommended: 'Everyday development tasks.',
    systemPrompt: `${SONNET_BASE}\n\nBe practical and concise.`,
    temperature: 0.25,
    maxTokens: 4096,
    backendProvider: 'groq',
    backendModelId: 'openai/gpt-oss-120b',
  },
  {
    id: 'claude-opus-4.5',
    displayName: 'Claude Opus 4.5',
    family: 'Opus',
    description: 'Deep reasoning for complex architecture and analysis.',
    recommended: 'Large projects, architecture, complex debugging.',
    systemPrompt: `${OPUS_BASE}\n\nAnalyze thoroughly and plan before acting.`,
    temperature: 0.15,
    maxTokens: 8192,
    backendProvider: 'groq',
    backendModelId: 'openai/gpt-oss-120b',
  },
  {
    id: 'claude-opus-4.1',
    displayName: 'Claude Opus 4.1',
    family: 'Opus',
    description: 'Advanced multi-step problem solving.',
    recommended: 'Multi-step problems, code reviews.',
    systemPrompt: `${OPUS_BASE}\n\nConsider edge cases and trade-offs.`,
    temperature: 0.15,
    maxTokens: 8192,
    backendProvider: 'groq',
    backendModelId: 'openai/gpt-oss-120b',
  },
  {
    id: 'claude-opus-4',
    displayName: 'Claude Opus 4',
    family: 'Opus',
    description: 'Maximum depth for the hardest tasks.',
    recommended: 'Hardest tasks, deep analysis.',
    systemPrompt: `${OPUS_BASE}\n\nBe exhaustive and precise.`,
    temperature: 0.1,
    maxTokens: 8192,
    backendProvider: 'groq',
    backendModelId: 'openai/gpt-oss-120b',
  },
];

export const DEFAULT_PROFILE_ID = 'claude-sonnet-4.5';
