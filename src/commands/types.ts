import type { Session } from '../core/session.js';

export interface CommandUI {
  clearTranscript(): void;
  exit(): void;
  setInput?(value: string): void;
}

export type CommandCategory = 'session' | 'project' | 'agent' | 'config';

export interface SlashCommand {
  name: string;
  aliases?: string[];
  description: string;
  usage?: string;
  category: CommandCategory;
  handler: (ctx: CommandContext) => Promise<void> | void;
}

export interface CommandContext {
  session: Session;
  args: string;
  argv: string[];
  raw: string;
  ui: CommandUI;
  registry: import('./registry.js').CommandRegistry;
}
