import { z } from 'zod';
import path from 'node:path';
import { defineTool } from './types.js';
import { assessCommand } from '../security/commands.js';
import {
  childEnv,
  listBackground,
  runProcess,
  shellInvocation,
  startBackground,
  stopBackground,
} from '../utils/process.js';
import { formatDuration, oneLine, truncate, truncateLines } from '../utils/text.js';

export const runCommandTool = defineTool({
  name: 'run_command',
  description:
    'Run a terminal command (PowerShell on Windows). Use for builds, tests, linters, package managers and git. Set background=true for dev servers. Dangerous commands require approval.',
  risk: 'exec',
  schema: z.object({
    command: z.string().min(1).max(8000).describe('Command to execute.'),
    cwd: z.string().optional().describe('Working directory (defaults to the project root).'),
    timeout_ms: z.number().int().min(1000).max(600_000).optional().describe('Kill after this many ms (default 120000).'),
    background: z.boolean().optional().describe('Start a long-running process and return immediately with its PID.'),
    wait_ms: z.number().int().min(500).max(15_000).optional().describe('With background=true, how long to capture startup output (default 2500).'),
  }),
  action: (args) => `Run: ${oneLine(args.command, 90)}`,
  detail: (args) => args.command,
  assess: async (args, ctx) => {
    const cwd = args.cwd
      ? await ctx.guard.resolve(args.cwd, { mustExist: true, type: 'dir' })
      : ctx.cwd;
    const assessment = assessCommand(args.command, {
      cwd,
      extraRoots: ctx.guard.approvedRoots,
    });
    return {
      risk: assessment.risk === 'dangerous' ? 'dangerous' : 'exec',
      alwaysAsk: assessment.installs || assessment.admin,
      detail: [
        args.command,
        assessment.reasons.length ? `\nWhy: ${assessment.reasons.join('; ')}` : '',
        args.background ? '\nRuns in the background.' : '',
      ].join(''),
      action: `${args.background ? 'Start' : 'Run'}: ${oneLine(args.command, 80)}`,
      rememberKey: `run_command:${assessment.risk}`,
    };
  },
  execute: async (args, ctx) => {
    const cwd = args.cwd
      ? await ctx.guard.resolve(args.cwd, { mustExist: true, type: 'dir' })
      : ctx.cwd;
    const { file, args: argv } = shellInvocation(args.command);

    if (args.background) {
      const started = await startBackground(file, argv, {
        cwd,
        command: args.command,
        env: childEnv(),
        waitMs: args.wait_ms ?? 2500,
      });
      if (started.exited) {
        return {
          ok: false,
          output: `Process exited immediately with code ${started.code ?? 'null'}.\n${truncate(started.output, 8000, '\n…[truncated]')}`,
          meta: { exitCode: started.code ?? undefined },
        };
      }
      return {
        ok: true,
        output: [
          `Started background process (PID ${started.pid}).`,
          started.output ? `Startup output:\n${truncate(started.output, 6000, '\n…[truncated]')}` : '(no output yet)',
          `Use stop_process with pid=${started.pid} to stop it.`,
        ].join('\n'),
        meta: { exitCode: 0 },
      };
    }

    const timeout = args.timeout_ms ?? 120_000;
    const result = await runProcess(file, argv, {
      cwd,
      timeoutMs: timeout,
      signal: ctx.signal,
      env: childEnv(),
    });
    const output = truncateLines(result.output || '(no output)', 900, 60_000).text;
    const status = result.aborted
      ? 'aborted'
      : result.timedOut
        ? `timed out after ${formatDuration(timeout)}`
        : `exit ${result.code ?? 'null'}`;
    return {
      ok: !result.aborted && !result.timedOut && (result.code === 0 || result.code === null),
      output: `$ ${args.command}\n${status} · ${formatDuration(result.durationMs)}\n\n${output}`,
      meta: {
        exitCode: result.code ?? undefined,
        durationMs: result.durationMs,
        truncated: result.truncated,
      },
    };
  },
});

export const stopProcessTool = defineTool({
  name: 'stop_process',
  description: 'Stop a background process started by FABLE (dev server, watcher).',
  risk: 'exec',
  schema: z.object({
    pid: z.number().int().positive().describe('PID returned by run_command with background=true.'),
  }),
  action: (args) => `Stop process ${args.pid}`,
  execute: async (args) => {
    const result = await stopBackground(args.pid);
    return { ok: result.stopped, output: result.message };
  },
});

export const listProcessesTool = defineTool({
  name: 'list_processes',
  description: 'List background processes managed by FABLE.',
  risk: 'read',
  schema: z.object({}),
  action: () => 'List background processes',
  execute: async () => {
    const running = listBackground();
    if (running.length === 0) return { ok: true, output: 'No FABLE-managed background processes.', meta: { count: 0 } };
    const lines = running.map(
      (p) => `${p.pid} · ${formatDuration(Date.now() - p.startedAt)} · ${truncate(p.command, 100)}\n  cwd: ${p.cwd}`,
    );
    return { ok: true, output: lines.join('\n'), meta: { count: running.length } };
  },
});

export const shellTools = [runCommandTool, stopProcessTool, listProcessesTool];

/** Resolve a path for display without throwing. */
export function displayCwd(cwd: string, value?: string): string {
  return value ? path.resolve(cwd, value) : cwd;
}
