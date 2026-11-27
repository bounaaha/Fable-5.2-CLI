import { z } from 'zod';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { defineTool, type ToolContext } from './types.js';
import { childEnv, runProcess } from '../utils/process.js';
import { truncateLines } from '../utils/text.js';

export interface GitResult {
  code: number | null;
  output: string;
  ok: boolean;
}

/** Runs git without a shell, so arguments cannot be injected. */
export async function runGit(
  args: string[],
  cwd: string,
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<GitResult> {
  const result = await runProcess('git', args, {
    cwd,
    timeoutMs: options.timeoutMs ?? 60_000,
    signal: options.signal,
    env: childEnv(),
  });
  return {
    code: result.code,
    output: result.output || (result.code === 0 ? '(no output)' : '(no output)'),
    ok: result.code === 0 && !result.timedOut,
  };
}

export async function isGitRepo(cwd: string): Promise<boolean> {
  try {
    await fs.access(path.join(cwd, '.git'));
    return true;
  } catch {
    return false;
  }
}

export async function currentBranch(cwd: string): Promise<string | undefined> {
  const result = await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], cwd, { timeoutMs: 10_000 });
  return result.ok ? result.output.trim() : undefined;
}

const OPERATIONS = [
  'status',
  'diff',
  'log',
  'show',
  'add',
  'commit',
  'init',
  'branch',
  'checkout',
] as const;

const READ_OPS = new Set(['status', 'diff', 'log', 'show']);

export const gitTool = defineTool({
  name: 'git',
  description:
    'Run structured git operations. Read: status, diff, log, show. Write: add, commit, init, branch, checkout. Push and destructive history operations are intentionally not available; use run_command with explicit approval.',
  risk: 'read',
  schema: z.object({
    operation: z.enum(OPERATIONS).describe('Git operation.'),
    paths: z.array(z.string()).max(100).optional().describe('Paths for add/diff/show.'),
    message: z.string().max(5000).optional().describe('Commit message (commit only).'),
    staged: z.boolean().optional().describe('For diff: show staged changes.'),
    limit: z.number().int().min(1).max(100).optional().describe('For log: number of commits (default 10).'),
    branch: z.string().max(120).optional().describe('For branch/checkout: branch name.'),
  }),
  action: (args) => `git ${args.operation}${args.operation === 'commit' ? ` -m "${args.message ?? ''}"` : ''}`,
  detail: (args) => {
    if (args.operation === 'commit') return args.message;
    if (args.paths?.length) return args.paths.join('\n');
    return undefined;
  },
  assess: async (args, ctx) => {
    const risk = READ_OPS.has(args.operation) ? 'read' : 'write';
    if (args.operation === 'add' || args.operation === 'diff' || args.operation === 'show') {
      for (const p of args.paths ?? []) {
        await ctx.guard.resolve(p);
      }
    }
    return {
      risk,
      action:
        args.operation === 'commit'
          ? 'Commit staged changes'
          : args.operation === 'add'
            ? `Stage ${args.paths?.length ? `${args.paths.length} path(s)` : 'all changes'}`
            : `git ${args.operation}`,
    };
  },
  execute: async (args, ctx) => {
    const repo = await isGitRepo(ctx.cwd);
    if (!repo && args.operation !== 'init') {
      return { ok: false, output: 'This directory is not a git repository. Run git with operation="init" first.' };
    }
    if (args.operation === 'commit' && !args.message?.trim()) {
      return { ok: false, output: 'A commit message is required.' };
    }
    const argv = buildArgs(args);
    if (!argv) return { ok: false, output: `Unsupported git operation: ${args.operation}` };
    const result = await runGit(argv, ctx.cwd, { signal: ctx.signal });
    const limited = truncateLines(result.output, 500, 30_000).text;
    return {
      ok: result.ok,
      output: `$ git ${argv.join(' ')}\n${limited}`,
      meta: { exitCode: result.code ?? undefined },
    };
  },
});

function buildArgs(args: {
  operation: (typeof OPERATIONS)[number];
  paths?: string[];
  message?: string;
  staged?: boolean;
  limit?: number;
  branch?: string;
}): string[] | null {
  const paths = args.paths?.filter(Boolean) ?? [];
  switch (args.operation) {
    case 'status':
      return ['status', '--short', '--branch'];
    case 'diff':
      return ['diff', ...(args.staged ? ['--staged'] : []), ...(paths.length ? ['--', ...paths] : [])];
    case 'log':
      return ['log', `-n${args.limit ?? 10}`, '--oneline', '--decorate'];
    case 'show':
      return ['show', '--stat', '--oneline', ...(paths.length ? [paths[0]!] : [])];
    case 'add':
      return ['add', ...(paths.length ? ['--', ...paths] : ['-A'])];
    case 'commit':
      return ['commit', '-m', args.message ?? ''];
    case 'init':
      return ['init'];
    case 'branch':
      if (!args.branch) return null;
      return ['branch', args.branch];
    case 'checkout':
      if (!args.branch) return null;
      return ['checkout', args.branch];
    default:
      return null;
  }
}

export async function gitSnapshot(ctx: ToolContext, maxDiffChars = 20_000): Promise<string> {
  if (!(await isGitRepo(ctx.cwd))) return 'Not a git repository.';
  const [status, diff, untracked] = await Promise.all([
    runGit(['status', '--short', '--branch'], ctx.cwd, { signal: ctx.signal }),
    runGit(['diff', '--stat'], ctx.cwd, { signal: ctx.signal }),
    runGit(['ls-files', '--others', '--exclude-standard'], ctx.cwd, { signal: ctx.signal }),
  ]);
  const parts = [`git status:\n${status.output}`];
  if (diff.output.trim()) parts.push(`git diff --stat:\n${diff.output}`);
  if (untracked.output.trim()) parts.push(`untracked files:\n${truncateLines(untracked.output, 40).text}`);
  return parts.join('\n\n').slice(0, maxDiffChars);
}
