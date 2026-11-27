import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createToolRegistry } from '../src/tools/index.js';
import { runProcess, childEnv, shellInvocation } from '../src/utils/process.js';
import { tempDir, removeDir, makeContext } from './helpers.js';

let dir = '';
let registry: ReturnType<typeof createToolRegistry>;

beforeEach(async () => {
  dir = await tempDir('fable-shell-');
  registry = createToolRegistry({ includeDelegate: false });
});

afterEach(async () => {
  await removeDir(dir);
});

describe('shell execution', () => {
  it('runs a command in the project directory', async () => {
    const ctx = await makeContext(dir);
    const result = await registry.run('run_command', { command: 'echo fable-ok' }, ctx);
    expect(result.ok).toBe(true);
    expect(result.output).toContain('fable-ok');
    expect(result.meta?.exitCode).toBe(0);
  });

  it('reports a non-zero exit code without throwing', async () => {
    const result = await runProcess('cmd', ['/c', 'exit 3'], { cwd: dir, timeoutMs: 15_000 });
    expect(result.code).toBe(3);
  });

  it('strips the Groq key and FABLE_* variables from child processes', async () => {
    const secret = 'gsk_this_should_never_reach_a_child';
    const previousKey = process.env.GROQ_API_KEY;
    const previousModel = process.env.FABLE_MODEL;
    process.env.GROQ_API_KEY = secret;
    process.env.FABLE_MODEL = 'should-be-removed';
    try {
      const env = childEnv();
      expect(env.GROQ_API_KEY).toBeUndefined();
      expect(env.FABLE_MODEL).toBeUndefined();

      const ctx = await makeContext(dir);
      const result = await registry.run('run_command', { command: 'Write-Output ok' }, ctx);
      expect(result.ok).toBe(true);
      expect(result.output).toContain('ok');
    } finally {
      if (previousKey === undefined) delete process.env.GROQ_API_KEY;
      else process.env.GROQ_API_KEY = previousKey;
      if (previousModel === undefined) delete process.env.FABLE_MODEL;
      else process.env.FABLE_MODEL = previousModel;
    }
  });

  it('redacts the API key if a command somehow echoes it', async () => {
    const secret = 'gsk_redaction_probe_123456';
    process.env.GROQ_API_KEY = secret;
    try {
      const ctx = await makeContext(dir);
      const result = await registry.run('run_command', { command: 'echo gsk_redaction_probe_123456' }, ctx);
      expect(result.output).not.toContain(secret);
      expect(result.output).toContain('[REDACTED]');
    } finally {
      delete process.env.GROQ_API_KEY;
    }
  });

  it('runs inside an approved extra directory', async () => {
    const extra = path.join(dir, 'other');
    await fs.mkdir(extra);
    const ctx = await makeContext(dir);
    ctx.guard.addRoot(extra);
    const result = await registry.run('run_command', { command: 'Write-Output "$PWD"', cwd: 'other' }, ctx);
    expect(result.ok).toBe(true);
    expect(result.output.replace(/\\/g, '/').toLowerCase()).toContain('other');
  });

  it('refuses a working directory outside approved roots', async () => {
    const ctx = await makeContext(dir);
    const result = await registry.run('run_command', { command: 'echo nope', cwd: '..' }, ctx);
    expect(result.ok).toBe(false);
    expect(result.output).toMatch(/outside the approved/i);
  });

  it('times out long-running foreground commands', async () => {
    const result = await runProcess(
      process.platform === 'win32' ? 'powershell.exe' : 'sh',
      process.platform === 'win32'
        ? ['-NoProfile', '-Command', 'Start-Sleep -Seconds 5']
        : ['-c', 'sleep 5'],
      { cwd: dir, timeoutMs: 1200 },
    );
    expect(result.timedOut).toBe(true);
  });

  it('uses PowerShell on Windows and a POSIX shell elsewhere', () => {
    const invocation = shellInvocation('echo hi');
    if (process.platform === 'win32') {
      expect(invocation.file.toLowerCase()).toMatch(/powershell|pwsh/);
      expect(invocation.args.join(' ')).toContain('echo hi');
    } else {
      expect(invocation.file).toMatch(/sh$/);
    }
  });
});
