import { spawn, type ChildProcess } from 'node:child_process';
import { stripAnsi } from './text.js';
import { debugLog } from './logger.js';

export interface RunProcessOptions {
  cwd: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  maxOutputChars?: number;
}

export interface RunProcessResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  output: string;
  timedOut: boolean;
  aborted: boolean;
  durationMs: number;
  truncated: boolean;
}

/** Environment for child processes: FABLE secrets are never inherited. */
export function childEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.GROQ_API_KEY;
  for (const key of Object.keys(env)) {
    if (key.startsWith('FABLE_')) delete env[key];
  }
  env.PYTHONIOENCODING = 'utf-8';
  env.FORCE_COLOR = '0';
  env.NO_COLOR = '1';
  return { ...env, ...extra };
}

const MAX_CAPTURE = 400_000;

export function runProcess(
  file: string,
  args: string[],
  options: RunProcessOptions,
): Promise<RunProcessResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    const maxOutput = options.maxOutputChars ?? MAX_CAPTURE;
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;
    let aborted = false;
    let settled = false;

    let child: ChildProcess;
    try {
      child = spawn(file, args, {
        cwd: options.cwd,
        env: options.env ?? childEnv(),
        windowsHide: true,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve({
        code: null,
        signal: null,
        stdout: '',
        stderr: error instanceof Error ? error.message : String(error),
        output: error instanceof Error ? error.message : String(error),
        timedOut: false,
        aborted: false,
        durationMs: Date.now() - started,
        truncated: false,
      });
      return;
    }

    const append = (target: 'stdout' | 'stderr', chunk: Buffer): void => {
      const text = chunk.toString('utf8');
      if (target === 'stdout') {
        if (stdout.length < maxOutput) stdout += text;
        else truncated = true;
      } else if (stderr.length < maxOutput) stderr += text;
      else truncated = true;
    };

    child.stdout?.on('data', (chunk: Buffer) => append('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => append('stderr', chunk));

    const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (options.signal && abortListener) options.signal.removeEventListener('abort', abortListener);
      const out = stripAnsi(stdout).trimEnd();
      const err = stripAnsi(stderr).trimEnd();
      const combined = [out, err ? `[stderr]\n${err}` : ''].filter(Boolean).join('\n');
      resolve({
        code,
        signal,
        stdout: out,
        stderr: err,
        output: combined,
        timedOut,
        aborted,
        durationMs: Date.now() - started,
        truncated,
      });
    };

    const killTree = (reason: 'timeout' | 'abort'): void => {
      if (settled) return;
      if (reason === 'timeout') timedOut = true;
      else aborted = true;
      debugLog('process', `killing ${file} (${reason})`, { pid: child.pid });
      if (process.platform === 'win32' && child.pid) {
        try {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        } catch {
          child.kill('SIGKILL');
        }
      } else {
        child.kill('SIGKILL');
      }
      // Give the OS a moment, then resolve even if 'close' is delayed.
      setTimeout(() => finish(null, null), 1500).unref?.();
    };

    const timer = options.timeoutMs
      ? setTimeout(() => killTree('timeout'), options.timeoutMs)
      : undefined;
    timer?.unref?.();

    let abortListener: (() => void) | undefined;
    if (options.signal) {
      abortListener = () => killTree('abort');
      if (options.signal.aborted) abortListener();
      else options.signal.addEventListener('abort', abortListener, { once: true });
    }

    child.on('error', (error) => {
      stderr += `\n${error.message}`;
      finish(null, null);
    });
    child.on('close', (code, signal) => finish(code, signal));
  });
}

export interface BackgroundProcess {
  pid: number;
  command: string;
  cwd: string;
  startedAt: number;
  output: string;
  child: ChildProcess;
}

const background = new Map<number, BackgroundProcess>();

/** Starts a long-running process (dev server) without blocking the agent. */
export async function startBackground(
  file: string,
  args: string[],
  options: { cwd: string; command: string; env?: NodeJS.ProcessEnv; waitMs?: number },
): Promise<{ pid: number; output: string; exited: boolean; code: number | null }> {
  const child = spawn(file, args, {
    cwd: options.cwd,
    env: options.env ?? childEnv(),
    windowsHide: true,
    shell: false,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (!child.pid) throw new Error('Failed to start background process.');

  const record: BackgroundProcess = {
    pid: child.pid,
    command: options.command,
    cwd: options.cwd,
    startedAt: Date.now(),
    output: '',
    child,
  };
  background.set(child.pid, record);

  const capture = (chunk: Buffer): void => {
    const text = stripAnsi(chunk.toString('utf8'));
    record.output = `${record.output}${text}`.slice(-20_000);
  };
  child.stdout?.on('data', capture);
  child.stderr?.on('data', capture);
  let exited = false;
  let exitCode: number | null = null;
  child.on('exit', (code) => {
    exited = true;
    exitCode = code;
    record.output += `\n[process exited with code ${code ?? 'null'}]`;
  });
  child.unref();

  await new Promise((resolve) => setTimeout(resolve, options.waitMs ?? 2500));
  return { pid: child.pid, output: record.output.trim(), exited, code: exitCode };
}

export function listBackground(): Array<Omit<BackgroundProcess, 'child'>> {
  return [...background.values()].map(({ child, ...rest }) => rest);
}

export function getBackground(pid: number): BackgroundProcess | undefined {
  return background.get(pid);
}

export async function stopBackground(pid: number): Promise<{ stopped: boolean; message: string }> {
  const record = background.get(pid);
  if (!record) return { stopped: false, message: `No FABLE-managed process with PID ${pid}.` };
  try {
    if (process.platform === 'win32') {
      await new Promise<void>((resolve) => {
        const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
        killer.on('close', () => resolve());
        killer.on('error', () => resolve());
      });
    } else {
      record.child.kill('SIGTERM');
      setTimeout(() => {
        try {
          record.child.kill('SIGKILL');
        } catch {
          // Already gone.
        }
      }, 1500).unref?.();
    }
    background.delete(pid);
    return { stopped: true, message: `Stopped process ${pid}.` };
  } catch (error) {
    return { stopped: false, message: error instanceof Error ? error.message : String(error) };
  }
}

export async function stopAllBackground(): Promise<void> {
  for (const pid of [...background.keys()]) {
    await stopBackground(pid);
  }
}

/** Shell invocation args for PowerShell 7/5 or a POSIX shell. */
export function shellInvocation(command: string): { file: string; args: string[] } {
  if (process.platform === 'win32') {
    const script = [
      "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8",
      '$OutputEncoding=[Console]::OutputEncoding',
      "$ErrorActionPreference='Continue'",
      command,
      '$__fable_ok = $?',
      '$__fable_code = $LASTEXITCODE',
      'if ($__fable_code -ne $null) { exit $__fable_code }',
      'if (-not $__fable_ok) { exit 1 }',
      'exit 0',
    ].join('\n');
    return {
      file: 'powershell.exe',
      args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    };
  }
  return { file: '/bin/bash', args: ['-lc', command] };
}
