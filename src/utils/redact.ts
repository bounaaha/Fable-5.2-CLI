/**
 * Secret redaction. Any string that leaves the process (logs, diagnostics,
 * crash reports) passes through here first.
 */
const PATTERNS: RegExp[] = [
  /\bgsk_[A-Za-z0-9]{20,}\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bghp_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /(Bearer\s+)[A-Za-z0-9._-]{12,}/gi,
  /("(?:api[_-]?key|token|secret|password)"\s*:\s*")[^"]{6,}(")/gi,
];

export function redactSecrets(input: string, extraSecrets: string[] = []): string {
  let out = input;
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 8) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  for (const re of PATTERNS) {
    out = out.replace(re, (match, prefix?: string, suffix?: string) => {
      if (prefix && suffix) return `${prefix}[REDACTED]${suffix}`;
      if (prefix) return `${prefix}[REDACTED]`;
      return '[REDACTED]';
    });
  }
  return out;
}

export function maskSecret(secret: string | undefined): string {
  if (!secret) return '(not set)';
  if (secret.length <= 10) return '****';
  return `${secret.slice(0, 4)}…${secret.slice(-4)}`;
}
