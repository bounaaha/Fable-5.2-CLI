import { promises as fs } from 'node:fs';
import path from 'node:path';

export const DEFAULT_IGNORES = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  'dist',
  'build',
  'out',
  'coverage',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.idea',
  '.vscode',
  '.DS_Store',
  'Thumbs.db',
]);

export interface WalkEntry {
  path: string;
  relative: string;
  type: 'file' | 'dir';
  size: number;
  depth: number;
}

export interface WalkOptions {
  maxEntries?: number;
  maxDepth?: number;
  includeDirs?: boolean;
  ignore?: Set<string>;
  ignoreGlobs?: string[];
}

/** Recursively walks a directory without following symlinks. Deterministic order. */
export async function walk(root: string, options: WalkOptions = {}): Promise<WalkEntry[]> {
  const {
    maxEntries = 5000,
    maxDepth = 12,
    includeDirs = false,
    ignore = DEFAULT_IGNORES,
    ignoreGlobs = [],
  } = options;

  const results: WalkEntry[] = [];
  const matchers = ignoreGlobs.map(globToRegExp);

  async function visit(dir: string, depth: number): Promise<void> {
    if (results.length >= maxEntries) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => {
      const ad = a.isDirectory() ? 0 : 1;
      const bd = b.isDirectory() ? 0 : 1;
      return ad - bd || a.name.localeCompare(b.name);
    });
    for (const entry of entries) {
      if (results.length >= maxEntries) return;
      if (ignore.has(entry.name)) continue;
      if (entry.name === '.fable') continue;
      const full = path.join(dir, entry.name);
      const relative = path.relative(root, full).replace(/\\/g, '/');
      if (matchers.some((re) => re.test(relative))) continue;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (includeDirs) {
          results.push({ path: full, relative, type: 'dir', size: 0, depth });
        }
        if (depth < maxDepth) await visit(full, depth + 1);
      } else if (entry.isFile()) {
        let size = 0;
        try {
          size = (await fs.stat(full)).size;
        } catch {
          // Ignore files that vanish or cannot be stat'ed.
        }
        results.push({ path: full, relative, type: 'file', size, depth });
      }
    }
  }

  await visit(root, 0);
  return results;
}

/** Small glob matcher supporting `**`, `*`, `?` and character classes. */
export function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
  let out = '^';
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i]!;
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        i++;
        if (normalized[i + 1] === '/') {
          i++;
          out += '(?:.*/)?';
        } else {
          out += '.*';
        }
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else if (ch === '{') {
      const end = normalized.indexOf('}', i);
      if (end === -1) {
        out += '\\{';
      } else {
        const parts = normalized.slice(i + 1, end).split(',');
        out += `(?:${parts.map(escapeRegExp).join('|')})`;
        i = end;
      }
    } else if ('\\^$.|+()[]'.includes(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  out += '$';
  return new RegExp(out, 'i');
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

export async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await fs.stat(target)).isDirectory();
  } catch {
    return false;
  }
}

export async function isFile(target: string): Promise<boolean> {
  try {
    return (await fs.stat(target)).isFile();
  } catch {
    return false;
  }
}

export async function countFiles(root: string, max = 50_000): Promise<number> {
  let count = 0;
  async function visit(dir: string): Promise<void> {
    if (count >= max) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (count >= max) return;
      if (DEFAULT_IGNORES.has(entry.name) || entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) await visit(path.join(dir, entry.name));
      else if (entry.isFile()) count++;
    }
  }
  await visit(root);
  return count;
}
