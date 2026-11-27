import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { pathExists, walk } from '../utils/fsx.js';
import { truncate } from '../utils/text.js';
import { debugLog } from '../utils/logger.js';

const entrySchema = z.object({
  text: z.string().min(1),
  at: z.string(),
  source: z.string().optional(),
});

const memorySchema = z.object({
  version: z.literal(1).default(1),
  facts: z.array(entrySchema).default([]),
  decisions: z.array(entrySchema).default([]),
  issues: z.array(entrySchema).default([]),
});

export type MemoryEntry = z.infer<typeof entrySchema>;
export type MemoryKind = 'facts' | 'decisions' | 'issues';
export type ProjectMemory = z.infer<typeof memorySchema>;

export const FABLE_MD = 'FABLE.md';

/**
 * Project-scoped memory. Lives inside the project so it can be reviewed,
 * committed and edited by the user.
 */
export class ProjectMemoryStore {
  readonly cwd: string;
  readonly stateDir: string;
  readonly memoryFile: string;
  readonly fableMdPath: string;
  private memory: ProjectMemory = { version: 1, facts: [], decisions: [], issues: [] };
  private instructions = '';

  constructor(cwd: string) {
    this.cwd = cwd;
    this.stateDir = path.join(cwd, '.fable');
    this.memoryFile = path.join(this.stateDir, 'memory.json');
    this.fableMdPath = path.join(cwd, FABLE_MD);
  }

  async load(): Promise<void> {
    this.instructions = await this.readInstructions();
    try {
      const raw = await fs.readFile(this.memoryFile, 'utf8');
      const parsed = memorySchema.safeParse(JSON.parse(raw));
      if (parsed.success) this.memory = parsed.data;
      else debugLog('memory', 'invalid memory.json, starting fresh', parsed.error.issues[0]);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code !== 'ENOENT') debugLog('memory', `failed to load memory: ${err.message}`);
    }
  }

  private async readInstructions(): Promise<string> {
    try {
      const raw = await fs.readFile(this.fableMdPath, 'utf8');
      return truncate(raw, 14_000);
    } catch {
      return '';
    }
  }

  get projectInstructions(): string {
    return this.instructions;
  }

  hasInstructions(): boolean {
    return this.instructions.trim().length > 0;
  }

  async reload(): Promise<void> {
    this.instructions = await this.readInstructions();
  }

  async save(): Promise<void> {
    await fs.mkdir(this.stateDir, { recursive: true });
    await fs.writeFile(this.memoryFile, `${JSON.stringify(this.memory, null, 2)}\n`, 'utf8');
  }

  snapshot(): ProjectMemory {
    return structuredCloneSafe(this.memory);
  }

  list(kind: MemoryKind): MemoryEntry[] {
    return [...this.memory[kind]];
  }

  all(): Array<MemoryEntry & { kind: MemoryKind }> {
    return (['facts', 'decisions', 'issues'] as const).flatMap((kind) =>
      this.memory[kind].map((entry) => ({ ...entry, kind })),
    );
  }

  async add(kind: MemoryKind, text: string, source = 'agent'): Promise<MemoryEntry> {
    const entry: MemoryEntry = {
      text: text.trim(),
      at: new Date().toISOString(),
      ...(source ? { source } : {}),
    };
    this.memory[kind].push(entry);
    if (this.memory[kind].length > 200) this.memory[kind].shift();
    await this.save();
    return entry;
  }

  async remove(index: number): Promise<(MemoryEntry & { kind: MemoryKind }) | undefined> {
    const all = this.all();
    const target = all[index];
    if (!target) return undefined;
    const bucket = this.memory[target.kind];
    const idx = bucket.findIndex((e) => e.at === target.at && e.text === target.text);
    if (idx === -1) return undefined;
    bucket.splice(idx, 1);
    await this.save();
    return target;
  }

  /** Compact memory block injected into the system prompt. */
  promptBlock(): string {
    const parts: string[] = [];
    if (this.instructions.trim()) {
      parts.push(`<project_instructions source="FABLE.md">\n${this.instructions.trim()}\n</project_instructions>`);
    }
    const facts = this.memory.facts.slice(-15);
    const decisions = this.memory.decisions.slice(-10);
    const issues = this.memory.issues.slice(-8);
    if (facts.length || decisions.length || issues.length) {
      const lines: string[] = ['<project_memory>'];
      if (facts.length) {
        lines.push('Facts:');
        for (const f of facts) lines.push(`- ${f.text}`);
      }
      if (decisions.length) {
        lines.push('Decisions:');
        for (const d of decisions) lines.push(`- ${d.text}`);
      }
      if (issues.length) {
        lines.push('Known issues:');
        for (const i of issues) lines.push(`- ${i.text}`);
      }
      lines.push('</project_memory>');
      parts.push(lines.join('\n'));
    }
    return parts.join('\n\n');
  }

  async detectStack(): Promise<string> {
    const signals: string[] = [];
    const readJson = async (file: string) => {
      try {
        return JSON.parse(await fs.readFile(path.join(this.cwd, file), 'utf8')) as Record<string, unknown>;
      } catch {
        return undefined;
      }
    };

    if (await pathExists(path.join(this.cwd, 'package.json'))) {
      const pkg = await readJson('package.json');
      const deps = {
        ...((pkg?.dependencies as Record<string, string>) ?? {}),
        ...((pkg?.devDependencies as Record<string, string>) ?? {}),
      };
      const names = Object.keys(deps);
      const frameworks: string[] = [];
      if (names.includes('next')) frameworks.push('Next.js');
      if (names.includes('react')) frameworks.push('React');
      if (names.includes('vue')) frameworks.push('Vue');
      if (names.includes('svelte')) frameworks.push('Svelte');
      if (names.includes('express')) frameworks.push('Express');
      if (names.includes('vite')) frameworks.push('Vite');
      if (names.includes('typescript')) frameworks.push('TypeScript');
      if (names.includes('ink')) frameworks.push('Ink');
      const pkgManager = (await pathExists(path.join(this.cwd, 'pnpm-lock.yaml')))
        ? 'pnpm'
        : (await pathExists(path.join(this.cwd, 'yarn.lock')))
          ? 'yarn'
          : (await pathExists(path.join(this.cwd, 'bun.lockb')))
            ? 'bun'
            : 'npm';
      signals.push(`Node.js project (${pkgManager})${frameworks.length ? ` using ${frameworks.join(', ')}` : ''}`);
    }
    if (await pathExists(path.join(this.cwd, 'pyproject.toml'))) signals.push('Python (pyproject.toml)');
    else if (await pathExists(path.join(this.cwd, 'requirements.txt'))) signals.push('Python (requirements.txt)');
    if (await pathExists(path.join(this.cwd, 'Cargo.toml'))) signals.push('Rust (Cargo)');
    if (await pathExists(path.join(this.cwd, 'go.mod'))) signals.push('Go module');
    if (await pathExists(path.join(this.cwd, 'pom.xml'))) signals.push('Java (Maven)');
    if (await pathExists(path.join(this.cwd, 'build.gradle'))) signals.push('Java/Kotlin (Gradle)');
    if (await pathExists(path.join(this.cwd, '*.sln'))) signals.push('C# solution');
    if (signals.length === 0) {
      const entries = await walk(this.cwd, { maxEntries: 40, maxDepth: 1 });
      signals.push(entries.length === 0 ? 'Empty directory' : 'No recognized build system');
    }
    return signals.join('; ');
  }

  /** Compact project structure for prompts (bounded). */
  async structureSummary(maxFiles = 120): Promise<string> {
    const entries = await walk(this.cwd, { maxEntries: maxFiles, maxDepth: 3 });
    if (entries.length === 0) return '(empty directory)';
    const lines = entries.map((entry) =>
      `${entry.type === 'dir' ? '📁' : '·'} ${entry.relative}${entry.type === 'dir' ? '/' : ''}`,
    );
    return lines.join('\n');
  }

  async plansDir(): Promise<string> {
    const dir = path.join(this.stateDir, 'plans');
    await fs.mkdir(dir, { recursive: true });
    return dir;
  }
}

function structuredCloneSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
