import { promises as fs } from 'node:fs';
import path from 'node:path';
import { redactSecrets } from './redact.js';

let logPath: string | null = null;
const loggingEnabled = process.env.FABLE_DEBUG === '1' || process.env.FABLE_DEBUG === 'true';

export function setLogFile(file: string | null): void {
  logPath = file;
}

export function debugLog(scope: string, message: string, data?: unknown): void {
  if (!loggingEnabled) return;
  const secret = process.env.GROQ_API_KEY;
  const line = `[${new Date().toISOString()}] [${scope}] ${message}${
    data === undefined ? '' : ` ${safeJson(data)}`
  }\n`;
  const clean = redactSecrets(line, secret ? [secret] : []);
  if (process.env.FABLE_DEBUG_STDERR === '1') process.stderr.write(clean);
  if (logPath) {
    void fs
      .mkdir(path.dirname(logPath), { recursive: true })
      .then(() => fs.appendFile(logPath!, clean, 'utf8'))
      .catch(() => undefined);
  }
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value, (_key, v) =>
      typeof v === 'string' ? v.slice(0, 500) : v,
    ) ?? '';
  } catch {
    return '[unserializable]';
  }
}

export function isDebug(): boolean {
  return loggingEnabled;
}
