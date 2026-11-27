import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createToolRegistry } from '../src/tools/index.js';
import { tempDir, removeDir, writeFile, makeContext } from './helpers.js';

let dir = '';
let registry: ReturnType<typeof createToolRegistry>;

beforeEach(async () => {
  dir = await tempDir('fable-tools-');
  registry = createToolRegistry({ includeDelegate: false });
});

afterEach(async () => {
  await removeDir(dir);
});

describe('file tools', () => {
  it('writes, reads, edits and deletes a real file', async () => {
    const ctx = await makeContext(dir);

    const written = await registry.run('write_file', { path: 'src/greet.ts', content: 'export const name = "Ada";\n' }, ctx);
    expect(written.ok).toBe(true);
    expect(await fs.readFile(path.join(dir, 'src/greet.ts'), 'utf8')).toBe('export const name = "Ada";\n');

    const read = await registry.run('read_file', { path: 'src/greet.ts' }, ctx);
    expect(read.ok).toBe(true);
    expect(read.output).toContain('1 | export const name');
    expect(read.meta?.lines).toBe(2);

    const edited = await registry.run(
      'edit_file',
      { path: 'src/greet.ts', old_string: '"Ada"', new_string: '"Grace"' },
      ctx,
    );
    expect(edited.ok).toBe(true);
    expect(await fs.readFile(path.join(dir, 'src/greet.ts'), 'utf8')).toContain('Grace');

    const deleteCtx = await makeContext(dir);
    deleteCtx.permissions.setHandler(async () => ({ allow: true }));
    const deleted = await registry.run('delete_path', { path: 'src/greet.ts' }, deleteCtx);
    expect(deleted.ok).toBe(true);
    expect(await fs.readdir(path.join(dir, 'src'))).toHaveLength(0);
  });

  it('refuses a non-unique edit unless replace_all is set', async () => {
    const ctx = await makeContext(dir);
    await writeFile(dir, 'notes.txt', 'one two one\n');
    const failed = await registry.run(
      'edit_file',
      { path: 'notes.txt', old_string: 'one', new_string: 'three' },
      ctx,
    );
    expect(failed.ok).toBe(false);
    expect(failed.output).toMatch(/unique|multiple/i);

    const replaced = await registry.run(
      'edit_file',
      { path: 'notes.txt', old_string: 'one', new_string: 'three', replace_all: true },
      ctx,
    );
    expect(replaced.ok).toBe(true);
    expect(await fs.readFile(path.join(dir, 'notes.txt'), 'utf8')).toBe('three two three\n');
  });

  it('lists, globs and searches the project tree', async () => {
    const ctx = await makeContext(dir);
    await writeFile(dir, 'src/core/a.ts', 'const needle = 1;\n');
    await writeFile(dir, 'src/ui/b.tsx', 'export const x = 2;\n');
    await writeFile(dir, 'README.md', '# demo\nneedle here\n');

    const list = await registry.run('list_files', { depth: 3 }, ctx);
    expect(list.ok).toBe(true);
    expect(list.output).toContain('src/');
    expect(list.output).toContain('a.ts');

    const glob = await registry.run('glob_files', { pattern: '**/*.ts' }, ctx);
    expect(glob.ok).toBe(true);
    expect(glob.output).toContain('src/core/a.ts');
    expect(glob.output).not.toContain('b.tsx');

    const search = await registry.run('search_content', { pattern: 'needle' }, ctx);
    expect(search.ok).toBe(true);
    expect(search.output).toContain('core/a.ts');
    expect(search.output).toContain('README.md');
  });

  it('blocks traversal outside the project', async () => {
    const ctx = await makeContext(dir);
    const result = await registry.run('read_file', { path: '../outside.txt' }, ctx);
    expect(result.ok).toBe(false);
    expect(result.output).toMatch(/outside the approved|security/i);
  });

  it('enforces readonly mode for writes', async () => {
    const ctx = await makeContext(dir, { mode: 'readonly' });
    const result = await registry.run('write_file', { path: 'blocked.txt', content: 'nope' }, ctx);
    expect(result.ok).toBe(false);
    expect(result.denied).toBe(true);
    expect(await fs.readdir(dir)).toHaveLength(0);
  });

  it('requires approval before reading secret files, even in autonomous mode', async () => {
    const ctx = await makeContext(dir);
    await writeFile(dir, '.env', 'SECRET=1\n');
    const result = await registry.run('read_file', { path: '.env' }, ctx);
    expect(result.ok).toBe(false);
    expect(result.denied).toBe(true);
  });

  it('refuses to delete the working directory or a root', async () => {
    const ctx = await makeContext(dir);
    expect((await registry.run('delete_path', { path: '.', recursive: true }, ctx)).ok).toBe(false);
    expect((await registry.run('delete_path', { path: path.parse(dir).root, recursive: true }, ctx)).ok).toBe(false);
  });

  it('returns a readable error for invalid arguments', async () => {
    const ctx = await makeContext(dir);
    const result = await registry.run('read_file', {}, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toBe('invalid_args');
    expect(result.output).toMatch(/Invalid arguments/i);
  });

  it('creates parent directories automatically', async () => {
    const ctx = await makeContext(dir);
    const result = await registry.run('write_file', { path: 'deep/nested/file.txt', content: 'x' }, ctx);
    expect(result.ok).toBe(true);
    expect(await fs.readFile(path.join(dir, 'deep', 'nested', 'file.txt'), 'utf8')).toBe('x');
  });
});
