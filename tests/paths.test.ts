import { describe, it, expect } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { PathGuard, PathSecurityError } from '../src/security/paths.js';
import { tempDir, removeDir, writeFile } from './helpers.js';

describe('PathGuard', () => {
  it('resolves relative and absolute paths inside the working directory', async () => {
    const cwd = await tempDir();
    try {
      const file = await writeFile(cwd, 'src/app.ts', 'hello');
      const guard = new PathGuard({ cwd });
      expect(await guard.resolve('src/app.ts', { mustExist: true, type: 'file' })).toBe(await fs.realpath(file));
      expect(await guard.resolve(file)).toBe(await fs.realpath(file));
    } finally {
      await removeDir(cwd);
    }
  });

  it('rejects traversal outside approved roots', async () => {
    const parent = await tempDir();
    const cwd = path.join(parent, 'project');
    await fs.mkdir(cwd);
    try {
      const guard = new PathGuard({ cwd });
      await expect(guard.resolve('../secret.txt')).rejects.toBeInstanceOf(PathSecurityError);
      await expect(guard.resolve(path.join(parent, 'secret.txt'))).rejects.toThrow(/outside the approved/i);
    } finally {
      await removeDir(parent);
    }
  });

  it('blocks FABLE internal state directories', async () => {
    const cwd = await tempDir();
    try {
      const guard = new PathGuard({ cwd, protectedDirs: [path.join(cwd, '.fable')] });
      await expect(guard.resolve('.fable/settings.json')).rejects.toThrow(/internal state/i);
    } finally {
      await removeDir(cwd);
    }
  });

  it('allows explicitly approved extra roots but not their siblings', async () => {
    const root = await tempDir();
    const cwd = path.join(root, 'a');
    const extra = path.join(root, 'b');
    await fs.mkdir(cwd);
    await fs.mkdir(extra);
    try {
      const guard = new PathGuard({ cwd, extraRoots: [extra] });
      await writeFile(extra, 'note.txt', 'ok');
      expect(await guard.resolve(path.join(extra, 'note.txt'), { mustExist: true, type: 'file' })).toContain('note.txt');
      await expect(guard.resolve(path.join(root, 'c.txt'))).rejects.toBeInstanceOf(PathSecurityError);
    } finally {
      await removeDir(root);
    }
  });

  it('detects secret-looking files and sensitive directories', async () => {
    const cwd = await tempDir();
    try {
      const guard = new PathGuard({ cwd });
      expect(guard.isSecretPath(path.join(cwd, '.env'))).toBe(true);
      expect(guard.isSecretPath(path.join(cwd, '.env.example'))).toBe(false);
      expect(guard.isSecretPath(path.join(cwd, 'id_rsa'))).toBe(true);
      expect(guard.isSecretPath(path.join(cwd, 'src', 'key.pem'))).toBe(true);
      expect(guard.isSecretPath(path.join(cwd, 'src', 'app.ts'))).toBe(false);
    } finally {
      await removeDir(cwd);
    }
  });

  it('refuses to approve the filesystem root or the whole home directory', async () => {
    const cwd = await tempDir();
    try {
      const guard = new PathGuard({ cwd });
      const home = process.env.USERPROFILE ?? process.env.HOME;
      if (home) await expect(guard.resolveNewRoot(home)).rejects.toThrow(/home directory/i);
      const parsed = path.parse(cwd);
      await expect(guard.resolveNewRoot(parsed.root)).rejects.toBeInstanceOf(PathSecurityError);
    } finally {
      await removeDir(cwd);
    }
  });

  it('refuses destructive operations against roots and the cwd', async () => {
    const cwd = await tempDir();
    try {
      const guard = new PathGuard({ cwd });
      expect(() => guard.assertDestructiveSafe(cwd)).toThrow(/working directory/i);
      const parsed = path.parse(cwd);
      expect(() => guard.assertDestructiveSafe(parsed.root)).toThrow(/filesystem root/i);
    } finally {
      await removeDir(cwd);
    }
  });
});
