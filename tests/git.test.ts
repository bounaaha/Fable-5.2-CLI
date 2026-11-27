import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { runGit, isGitRepo, currentBranch, gitSnapshot } from '../src/tools/git.js';
import { tempDir, removeDir, writeFile, makeContext } from './helpers.js';

let dir = '';

beforeEach(async () => {
  dir = await tempDir('fable-git-');
});

afterEach(async () => {
  await removeDir(dir);
});

async function initRepo(): Promise<void> {
  expect((await runGit(['init'], dir)).ok).toBe(true);
  expect((await runGit(['config', 'user.email', 'fable@example.com'], dir)).ok).toBe(true);
  expect((await runGit(['config', 'user.name', 'FABLE Test'], dir)).ok).toBe(true);
  expect((await runGit(['config', 'commit.gpgsign', 'false'], dir)).ok).toBe(true);
}

describe('git integration', () => {
  it('detects repositories and reports the branch', async () => {
    expect(await isGitRepo(dir)).toBe(false);
    await initRepo();
    expect(await isGitRepo(dir)).toBe(true);
    await writeFile(dir, 'a.txt', 'one\n');
    await runGit(['add', '-A'], dir);
    const commit = await runGit(['commit', '-m', 'initial'], dir);
    expect(commit.ok).toBe(true);
    const branch = await currentBranch(dir);
    expect(typeof branch).toBe('string');
    expect(branch && branch.length).toBeGreaterThan(0);
  });

  it('returns status and diff output', async () => {
    await initRepo();
    await writeFile(dir, 'a.txt', 'one\n');
    await runGit(['add', '-A'], dir);
    await runGit(['commit', '-m', 'initial'], dir);

    await writeFile(dir, 'a.txt', 'two\n');
    const status = await runGit(['status', '--short'], dir);
    expect(status.ok).toBe(true);
    expect(status.output).toContain('a.txt');

    const diff = await runGit(['diff'], dir);
    expect(diff.ok).toBe(true);
    expect(diff.output).toContain('-one');
    expect(diff.output).toContain('+two');
  });

  it('builds a snapshot for prompts', async () => {
    await initRepo();
    await writeFile(dir, 'src/app.ts', 'export const a = 1;\n');
    const ctx = await makeContext(dir);
    const snapshot = await gitSnapshot(ctx, 8000);
    expect(snapshot).toContain('src/app.ts');
  });

  it('does not confuse a non-repository with a repository', async () => {
    const result = await runGit(['status'], dir);
    expect(result.ok).toBe(false);
    expect(result.code).not.toBe(0);
  });
});
