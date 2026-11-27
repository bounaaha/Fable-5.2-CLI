/** Minimal line diff (LCS) used for edit previews and change summaries. */

export type DiffKind = 'add' | 'del' | 'ctx';

export interface DiffLine {
  kind: DiffKind;
  text: string;
  oldLine?: number;
  newLine?: number;
}

export interface DiffResult {
  lines: DiffLine[];
  additions: number;
  deletions: number;
  truncated: boolean;
}

const MAX_DIFF_LINES = 2500;

export function diffLines(before: string, after: string, context = 3): DiffResult {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);

  if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES) {
    return {
      lines: [],
      additions: b.length,
      deletions: a.length,
      truncated: true,
    };
  }

  // LCS table (Uint32Array keeps memory reasonable for typical files).
  const n = a.length;
  const m = b.length;
  const table = new Uint32Array((n + 1) * (m + 1));
  const idx = (i: number, j: number) => i * (m + 1) + j;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[idx(i, j)] =
        a[i] === b[j]
          ? table[idx(i + 1, j + 1)]! + 1
          : Math.max(table[idx(i + 1, j)]!, table[idx(i, j + 1)]!);
    }
  }

  const raw: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      raw.push({ kind: 'ctx', text: a[i]!, oldLine: i + 1, newLine: j + 1 });
      i++;
      j++;
    } else if (table[idx(i + 1, j)]! >= table[idx(i, j + 1)]!) {
      raw.push({ kind: 'del', text: a[i]!, oldLine: i + 1 });
      i++;
    } else {
      raw.push({ kind: 'add', text: b[j]!, newLine: j + 1 });
      j++;
    }
  }
  while (i < n) raw.push({ kind: 'del', text: a[i]!, oldLine: ++i });
  while (j < m) raw.push({ kind: 'add', text: b[j]!, newLine: ++j });

  const additions = raw.filter((l) => l.kind === 'add').length;
  const deletions = raw.filter((l) => l.kind === 'del').length;

  // Trim long runs of unchanged lines, keeping `context` around changes.
  const keep = new Set<number>();
  raw.forEach((line, index) => {
    if (line.kind !== 'ctx') {
      for (let k = index - context; k <= index + context; k++) {
        if (k >= 0 && k < raw.length) keep.add(k);
      }
    }
  });

  const lines: DiffLine[] = [];
  let lastKept = -2;
  for (let index = 0; index < raw.length; index++) {
    if (!keep.has(index)) continue;
    if (lastKept !== -2 && index > lastKept + 1) {
      lines.push({ kind: 'ctx', text: '⋯' });
    }
    lines.push(raw[index]!);
    lastKept = index;
  }

  return { lines, additions, deletions, truncated: false };
}

/** Compact one-line summary, e.g. `+18 −4`. */
export function diffSummary(diff: DiffResult): string {
  if (diff.truncated) return 'large file';
  return `+${diff.additions} −${diff.deletions}`;
}
