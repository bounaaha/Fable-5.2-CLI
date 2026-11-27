import type { SlashCommand, CommandContext, CommandUI } from './types.js';
import type { Session } from '../core/session.js';
import { redactSecrets } from '../utils/redact.js';

export class CommandRegistry {
  private commands = new Map<string, SlashCommand>();
  private aliases = new Map<string, string>();

  register(command: SlashCommand): this {
    if (this.commands.has(command.name)) throw new Error(`Command /${command.name} already registered.`);
    this.commands.set(command.name, command);
    for (const alias of command.aliases ?? []) {
      if (this.aliases.has(alias) || this.commands.has(alias)) {
        throw new Error(`Command alias /${alias} already registered.`);
      }
      this.aliases.set(alias, command.name);
    }
    return this;
  }

  registerAll(commands: SlashCommand[]): this {
    for (const command of commands) this.register(command);
    return this;
  }

  list(): SlashCommand[] {
    return [...this.commands.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  find(name: string): SlashCommand | undefined {
    const key = name.toLowerCase();
    return this.commands.get(key) ?? this.commands.get(this.aliases.get(key) ?? '');
  }

  has(name: string): boolean {
    return Boolean(this.find(name));
  }

  /** Suggestions for a mistyped command. */
  suggestions(name: string): string[] {
    const key = name.toLowerCase();
    const names = [...this.commands.keys(), ...this.aliases.keys()];
    return names
      .map((candidate) => ({ candidate, distance: editDistance(key, candidate) }))
      .filter(({ candidate, distance }) => distance <= 2 || candidate.startsWith(key) || key.startsWith(candidate))
      .sort((a, b) => a.distance - b.distance)
      .slice(0, 3)
      .map(({ candidate }) => candidate);
  }

  /** Executes a slash command. Returns true when a command handled the input. */
  async execute(input: string, session: Session, ui: CommandUI): Promise<boolean> {
    const raw = input.trim();
    if (!raw.startsWith('/')) return false;
    const body = raw.slice(1).trim();
    if (!body) {
      await this.execute('/help', session, ui);
      return true;
    }
    const match = /^([^\s]+)\s*([\s\S]*)$/.exec(body);
    const name = (match?.[1] ?? '').toLowerCase();
    const args = (match?.[2] ?? '').trim();
    const command = this.find(name);

    if (!command) {
      const suggestions = this.suggestions(name);
      session.emitNotice(
        `Unknown command /${name}.${suggestions.length ? ` Did you mean ${suggestions.map((s) => `/${s}`).join(', ')}?` : ''} Type /help for the command list.`,
        'error',
      );
      return true;
    }

    const ctx: CommandContext = {
      session,
      args,
      argv: tokenize(args),
      raw,
      ui,
      registry: this,
    };
    try {
      await command.handler(ctx);
    } catch (error) {
      const message = redactSecrets(
        error instanceof Error ? error.message : String(error),
        process.env.GROQ_API_KEY ? [process.env.GROQ_API_KEY] : [],
      );
      session.emitNotice(`/${command.name} failed: ${message}`, 'error');
    }
    return true;
  }
}

/** Quote-aware tokenizer for command arguments. */
export function tokenize(input: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (const char of input) {
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += char;
  }
  if (current) tokens.push(current);
  return tokens;
}

function editDistance(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const dp = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
  for (let i = 0; i < rows; i++) dp[i]![0] = i;
  for (let j = 0; j < cols; j++) dp[0]![j] = j;
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      dp[i]![j] = Math.min(
        dp[i - 1]![j]! + 1,
        dp[i]![j - 1]! + 1,
        dp[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return dp[a.length]![b.length]!;
}
