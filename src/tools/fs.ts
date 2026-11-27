import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { defineTool, type ToolContext, type ToolResult } from './types.js';
import { PathSecurityError } from '../security/paths.js';
import { diffLines, diffSummary } from '../utils/diff.js';
import { isFile, walk } from '../utils/fsx.js';
import { countLines, formatBytes, pluralize, truncate } from '../utils/text.js';

const MAX_READ_BYTES = 2_000_000;
const MAX_WRITE_BYTES = 1_500_000;

async function readText(abs: string): Promise<string> {
  const stat = await fs.stat(abs);
  if (!stat.isFile()) throw new Error(`Not a file: ${abs}`);
  if (stat.size > MAX_READ_BYTES) {
    throw new Error(`File is too large to read (${formatBytes(stat.size)} > ${formatBytes(MAX_READ_BYTES)}).`);
  }
  const buffer = await fs.readFile(abs);
  if (buffer.subarray(0, 8000).includes(0)) {
    throw new Error('Binary file detected; refusing to read it as text.');
  }
  return buffer.toString('utf8');
}

function rel(ctx: ToolContext, abs: string): string {
  const value = path.relative(ctx.cwd, abs).replace(/\\/g, '/');
  return value && !value.startsWith('..') ? value : abs;
}

function detectEol(text: string): '\r\n' | '\n' {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function applyEol(text: string, eol: '\r\n' | '\n'): string {
  return eol === '\r\n' ? text.replace(/\r?\n/g, '\r\n') : text.replace(/\r\n/g, '\n');
}

function similarLocation(content: string, needle: string): string | undefined {
  const firstLine = needle.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 3);
  if (!firstLine) return undefined;
  const lines = content.split(/\r?\n/);
  const index = lines.findIndex((line) => line.trim() === firstLine || line.includes(firstLine));
  if (index === -1) return undefined;
  const from = Math.max(0, index - 2);
  const snippet = lines.slice(from, index + 3).join('\n');
  return `Closest match near line ${index + 1}:\n${truncate(snippet, 500)}`;
}

export const readFileTool = defineTool({
  name: 'read_file',
  description:
    'Read a UTF-8 text file from the project. Returns numbered lines. Use offset/limit for large files.',
  risk: 'read',
  schema: z.object({
    path: z.string().min(1).describe('File path relative to the working directory (or absolute inside an approved root).'),
    offset: z.number().int().min(1).optional().describe('1-based line to start from.'),
    limit: z.number().int().min(1).max(2000).optional().describe('Maximum lines to return (default 400).'),
  }),
  action: (args) => `Read ${args.path}`,
  assess: async (args, ctx) => {
    const abs = await ctx.guard.resolve(args.path, { mustExist: true, type: 'file' });
    if (ctx.guard.isSecretPath(abs)) {
      return {
        alwaysAsk: true,
        detail: 'This file may contain credentials or private keys.',
        action: `Read sensitive file ${rel(ctx, abs)}`,
      };
    }
    return { action: `Read ${rel(ctx, abs)}` };
  },
  execute: async (args, ctx) => {
    const abs = await ctx.guard.resolve(args.path, { mustExist: true, type: 'file' });
    const content = await readText(abs);
    const allLines = content.split(/\r?\n/);
    const offset = args.offset ?? 1;
    const limit = args.limit ?? 400;
    const slice = allLines.slice(offset - 1, offset - 1 + limit);
    if (slice.length === 0) {
      return { ok: true, output: `(${rel(ctx, abs)} is empty or offset ${offset} is past the end; ${allLines.length} lines)` };
    }
    const width = String(offset + slice.length - 1).length;
    const body = slice
      .map((line, index) => `${String(offset + index).padStart(width, ' ')} | ${line}`)
      .join('\n');
    const truncated = offset - 1 + slice.length < allLines.length;
    return {
      ok: true,
      output: `${rel(ctx, abs)} (${allLines.length} lines${truncated ? `, showing ${offset}-${offset + slice.length - 1}` : ''})\n${body}${
        truncated ? `\n… use offset=${offset + slice.length} to continue` : ''
      }`,
      meta: { lines: allLines.length, truncated },
    };
  },
});

export const writeFileTool = defineTool({
  name: 'write_file',
  description:
    'Create a file or replace its entire contents. Parent directories are created automatically. Prefer edit_file for small changes to existing files.',
  risk: 'write',
  schema: z.object({
    path: z.string().min(1).describe('File path relative to the working directory.'),
    content: z.string().describe('Full file contents to write.'),
  }),
  action: (args) => `Write ${args.path}`,
  assess: async (args, ctx) => {
    ctx.guard.assertWritable(await ctx.guard.resolve(args.path));
    let detail = `${countLines(args.content)} lines`;
    let risk: 'write' | undefined;
    try {
      const abs = await ctx.guard.resolve(args.path);
      if (await isFile(abs)) {
        const old = await readText(abs);
        const diff = diffLines(old, args.content);
        detail = `Overwrite existing file · ${diffSummary(diff)}${diff.truncated ? ' (large)' : ''}`;
      } else {
        detail = `Create new file · ${countLines(args.content)} lines`;
      }
    } catch {
      // New file or unreadable existing file.
    }
    return { detail, risk };
  },
  execute: async (args, ctx) => {
    const abs = await ctx.guard.resolve(args.path);
    ctx.guard.assertWritable(abs);
    if (Buffer.byteLength(args.content, 'utf8') > MAX_WRITE_BYTES) {
      return { ok: false, output: `Content is too large (max ${formatBytes(MAX_WRITE_BYTES)}).` };
    }
    let previous: string | null = null;
    try {
      previous = await readText(abs);
    } catch {
      previous = null;
    }
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, args.content, 'utf8');
    const diff = previous === null ? undefined : diffLines(previous, args.content);
    const summary =
      previous === null
        ? `Created ${rel(ctx, abs)} (${countLines(args.content)} lines)`
        : `Updated ${rel(ctx, abs)} (${diffSummary(diff!)}${diff!.truncated ? ', large file' : ''})`;
    return {
      ok: true,
      output: summary,
      meta: {
        filesChanged: [rel(ctx, abs)],
        additions: diff?.additions ?? countLines(args.content),
        deletions: diff?.deletions ?? 0,
        ...(diff && !diff.truncated ? { diff: diff.lines.slice(0, 40) } : {}),
        lines: countLines(args.content),
      },
    };
  },
});

export const editFileTool = defineTool({
  name: 'edit_file',
  description:
    'Replace an exact string in a file. old_string must be unique unless replace_all is true. Preserves the file’s line endings. Read the file first.',
  risk: 'write',
  schema: z.object({
    path: z.string().min(1).describe('File path relative to the working directory.'),
    old_string: z.string().min(1).describe('Exact text to replace, including indentation.'),
    new_string: z.string().describe('Replacement text.'),
    replace_all: z.boolean().optional().describe('Replace every occurrence instead of requiring uniqueness.'),
  }),
  action: (args) => `Edit ${args.path}`,
  assess: async (args, ctx) => {
    ctx.guard.assertWritable(await ctx.guard.resolve(args.path, { mustExist: true, type: 'file' }));
    return { detail: `Replace ${pluralize(countOccurrences(args.old_string, args.old_string), 'occurrence')} · +${countLines(args.new_string)} −${countLines(args.old_string)}` };
  },
  execute: async (args, ctx) => {
    const abs = await ctx.guard.resolve(args.path, { mustExist: true, type: 'file' });
    ctx.guard.assertWritable(abs);
    const raw = await readText(abs);
    if (raw.length > MAX_WRITE_BYTES) return { ok: false, output: 'File is too large to edit; use write_file or a smaller target.' };
    const eol = detectEol(raw);
    const before = applyEol(raw, '\n');
    const oldString = applyEol(args.old_string, '\n');
    const newString = applyEol(args.new_string, '\n');

    const occurrences = countOccurrences(before, oldString);
    if (occurrences === 0) {
      const hint = similarLocation(before, oldString);
      return {
        ok: false,
        output: `old_string was not found in ${rel(ctx, abs)}. Re-read the file and copy the exact text.${hint ? `\n${hint}` : ''}`,
      };
    }
    if (occurrences > 1 && !args.replace_all) {
      return {
        ok: false,
        output: `old_string occurs ${occurrences} times in ${rel(ctx, abs)}. Add more surrounding context to make it unique, or set replace_all=true.`,
      };
    }

    const updated = args.replace_all
      ? before.split(oldString).join(newString)
      : before.replace(oldString, newString);
    await fs.writeFile(abs, applyEol(updated, eol), 'utf8');
    const diff = diffLines(before, updated);
    return {
      ok: true,
      output: `Edited ${rel(ctx, abs)} · ${occurrences} replacement${occurrences === 1 ? '' : 's'} (${diffSummary(diff)})`,
      meta: {
        filesChanged: [rel(ctx, abs)],
        additions: diff.additions,
        deletions: diff.deletions,
        ...(diff.truncated ? {} : { diff: diff.lines.slice(0, 40) }),
      },
    };
  },
});

export const deletePathTool = defineTool({
  name: 'delete_path',
  description:
    'Delete a file or directory. Always requires explicit confirmation. Directories require recursive=true. Never deletes project roots or the working directory.',
  risk: 'dangerous',
  schema: z.object({
    path: z.string().min(1).describe('File or directory to delete.'),
    recursive: z.boolean().optional().describe('Required to delete a directory and its contents.'),
  }),
  action: (args) => `Delete ${args.path}`,
  assess: async (args, ctx) => {
    const abs = await ctx.guard.resolve(args.path, { mustExist: true });
    ctx.guard.assertDestructiveSafe(abs);
    const stat = await fs.lstat(abs);
    let count = 1;
    if (stat.isDirectory()) {
      const entries = await walk(abs, { maxEntries: 5000, maxDepth: 30 });
      count = entries.length + 1;
    }
    return {
      alwaysAsk: true,
      detail: `${stat.isDirectory() ? 'Directory' : 'File'} · ${pluralize(count, 'item')}${stat.isDirectory() && !args.recursive ? ' · recursive=true required' : ''}`,
      action: `Delete ${rel(ctx, abs)}`,
    };
  },
  execute: async (args, ctx) => {
    const abs = await ctx.guard.resolve(args.path, { mustExist: true });
    ctx.guard.assertDestructiveSafe(abs);
    const stat = await fs.lstat(abs);
    if (stat.isDirectory() && !args.recursive) {
      return { ok: false, output: 'Refusing to delete a directory without recursive=true.' };
    }
    await fs.rm(abs, { recursive: Boolean(args.recursive), force: false, maxRetries: 2 });
    return {
      ok: true,
      output: `Deleted ${rel(ctx, abs)}${stat.isDirectory() ? ' (directory)' : ''}.`,
      meta: { filesChanged: [rel(ctx, abs)] },
    };
  },
});

export const listFilesTool = defineTool({
  name: 'list_files',
  description:
    'Show the project tree (ignores node_modules, .git, dist, build and other generated directories).',
  risk: 'read',
  schema: z.object({
    path: z.string().optional().describe('Directory to list (defaults to the working directory).'),
    depth: z.number().int().min(1).max(5).optional().describe('Maximum depth (default 2).'),
    limit: z.number().int().min(10).max(1000).optional().describe('Maximum entries (default 300).'),
  }),
  action: (args) => `List ${args.path ?? '.'}`,
  execute: async (args, ctx) => {
    const base = args.path ? await ctx.guard.resolve(args.path, { mustExist: true, type: 'dir' }) : ctx.cwd;
    const limit = args.limit ?? 300;
    const entries = await walk(base, {
      maxEntries: limit,
      maxDepth: args.depth ?? 2,
      includeDirs: true,
    });
    if (entries.length === 0) return { ok: true, output: `(${rel(ctx, base)} is empty)` };
    const lines = entries.map((entry) => {
      const indent = '  '.repeat(Math.max(0, entry.depth));
      return entry.type === 'dir'
        ? `${indent}${path.basename(entry.path)}/`
        : `${indent}${path.basename(entry.path)}${entry.size > 0 ? `  ${formatBytes(entry.size)}` : ''}`;
    });
    return {
      ok: true,
      output: `${rel(ctx, base)}/\n${lines.join('\n')}\n${entries.length >= limit ? `… limited to ${limit} entries` : `${entries.length} entries`}`,
      meta: { count: entries.length },
    };
  },
});

export const globFilesTool = defineTool({
  name: 'glob_files',
  description:
    'Find files by glob pattern, e.g. "src/**/*.ts" or "**/*.{json,yml}". Case-insensitive; ignores generated directories.',
  risk: 'read',
  schema: z.object({
    pattern: z.string().min(1).describe('Glob pattern such as src/**/*.ts.'),
    path: z.string().optional().describe('Directory to search from (defaults to the working directory).'),
    limit: z.number().int().min(1).max(1000).optional().describe('Maximum results (default 200).'),
  }),
  action: (args) => `Find ${args.pattern}`,
  execute: async (args, ctx) => {
    const base = args.path ? await ctx.guard.resolve(args.path, { mustExist: true, type: 'dir' }) : ctx.cwd;
    const { globToRegExp } = await import('../utils/fsx.js');
    const matcher = globToRegExp(args.pattern);
    const entries = await walk(base, { maxEntries: 8000, maxDepth: 20 });
    const limit = args.limit ?? 200;
    const matches: string[] = [];
    for (const entry of entries) {
      const candidate = entry.relative;
      if (matcher.test(candidate) || matcher.test(`${path.basename(base)}/${candidate}`)) {
        matches.push(candidate);
        if (matches.length >= limit) break;
      }
    }
    return {
      ok: true,
      output: matches.length
        ? `Matched ${matches.length} file${matches.length === 1 ? '' : 's'} for ${args.pattern}:\n${matches.join('\n')}`
        : `No files matched "${args.pattern}" under ${rel(ctx, base)}.`,
      meta: { count: matches.length },
    };
  },
});

export const searchContentTool = defineTool({
  name: 'search_content',
  description:
    'Search file contents with a regular expression. Returns file:line matches. Use include to narrow by glob (e.g. "**/*.ts").',
  risk: 'read',
  schema: z.object({
    pattern: z.string().min(1).max(500).describe('JavaScript regular expression.'),
    path: z.string().optional().describe('Directory to search (defaults to the working directory).'),
    include: z.string().optional().describe('Glob filter relative to the search root, e.g. src/**/*.tsx.'),
    max_results: z.number().int().min(1).max(500).optional().describe('Maximum matches (default 80).'),
    case_sensitive: z.boolean().optional().describe('Default false.'),
  }),
  action: (args) => `Search "${args.pattern}"${args.include ? ` in ${args.include}` : ''}`,
  execute: async (args, ctx) => {
    const base = args.path ? await ctx.guard.resolve(args.path, { mustExist: true, type: 'dir' }) : ctx.cwd;
    let regex: RegExp;
    try {
      regex = new RegExp(args.pattern, args.case_sensitive ? '' : 'i');
    } catch (error) {
      return { ok: false, output: `Invalid regular expression: ${error instanceof Error ? error.message : String(error)}` };
    }
    const { globToRegExp } = await import('../utils/fsx.js');
    const include = args.include ? globToRegExp(args.include) : undefined;
    const entries = await walk(base, { maxEntries: 20_000, maxDepth: 20 });
    const limit = args.max_results ?? 80;
    const results: string[] = [];
    let filesScanned = 0;
    for (const entry of entries) {
      if (results.length >= limit) break;
      if (entry.size === 0 || entry.size > 600_000) continue;
      if (include && !include.test(entry.relative)) continue;
      let buffer: Buffer;
      try {
        buffer = await fs.readFile(entry.path);
      } catch {
        continue;
      }
      if (buffer.subarray(0, 4000).includes(0)) continue;
      filesScanned++;
      const lines = buffer.toString('utf8').split(/\r?\n/);
      for (let index = 0; index < lines.length; index++) {
        const line = lines[index]!;
        if (line.length > 4000) continue;
        if (regex.test(line)) {
          results.push(`${entry.relative}:${index + 1}: ${truncate(line.trim(), 300)}`);
          if (results.length >= limit) break;
        }
      }
    }
    return {
      ok: true,
      output: results.length
        ? `${results.length} match${results.length === 1 ? '' : 'es'} in ${filesScanned} files:\n${results.join('\n')}`
        : `No matches for /${args.pattern}/ in ${filesScanned} files.`,
      meta: { count: results.length },
    };
  },
});

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let index = 0;
  while ((index = haystack.indexOf(needle, index)) !== -1) {
    count++;
    index += needle.length;
  }
  return count;
}

export const fileTools = [
  readFileTool,
  writeFileTool,
  editFileTool,
  deletePathTool,
  listFilesTool,
  globFilesTool,
  searchContentTool,
];

export { PathSecurityError };
