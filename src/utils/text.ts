/** Text helpers shared by the TUI, tools and context manager. */

const ANSI_RE = /\u001B\[[0-9;?]*[A-Za-z]|\u001B\][^\u0007]*\u0007/g;

/** Approximate token count. Deliberately conservative for mixed code + prose. */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  const chars = text.length;
  const newlines = (text.match(/\n/g) ?? []).length;
  return Math.ceil(chars / 3.7) + newlines;
}

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '');
}

export function truncate(text: string, max: number, suffix = '…'): string {
  if (text.length <= max) return text;
  return text.slice(0, Math.max(0, max - suffix.length)) + suffix;
}

export function truncateMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  const half = Math.floor((max - 1) / 2);
  return `${text.slice(0, half)}…${text.slice(-half)}`;
}

/** Truncate by lines, keeping the head and the tail (useful for command output). */
export function truncateLines(
  text: string,
  maxLines: number,
  maxChars = 40_000,
): { text: string; truncated: boolean } {
  let out = text;
  let truncated = false;
  const lines = out.split(/\r?\n/);
  if (lines.length > maxLines) {
    const head = lines.slice(0, Math.ceil(maxLines * 0.6));
    const tail = lines.slice(-Math.floor(maxLines * 0.35));
    out = `${head.join('\n')}\n… ${lines.length - head.length - tail.length} lines omitted …\n${tail.join('\n')}`;
    truncated = true;
  }
  if (out.length > maxChars) {
    out = `${out.slice(0, maxChars)}\n… output truncated (${out.length - maxChars} chars omitted) …`;
    truncated = true;
  }
  return { text: out, truncated };
}

export function countLines(text: string): number {
  if (!text) return 0;
  return (text.match(/\n/g) ?? []).length + (text.endsWith('\n') ? 1 : 1);
}

export function pluralize(n: number, singular: string, plural?: string): string {
  return `${n} ${n === 1 ? singular : (plural ?? `${singular}s`)}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

export function formatMoney(usd: number): string {
  if (usd === 0) return '$0.0000';
  if (usd < 0.0001) return `<$0.0001`;
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(3)}`;
}

export function toPosixPath(p: string): string {
  return p.replace(/\\/g, '/');
}

export function relativeDisplay(root: string, target: string): string {
  const rel = toPosixPath(target).startsWith(toPosixPath(root))
    ? toPosixPath(target).slice(toPosixPath(root).length)
    : toPosixPath(target);
  return rel.replace(/^\/+/, '') || '.';
}

/** Turn a string into a safe single-line summary. */
export function oneLine(text: string, max = 120): string {
  const flat = stripAnsi(text).replace(/\s+/g, ' ').trim();
  return truncate(flat, max);
}
