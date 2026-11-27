import { promises as fs } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { getStateDir } from '../config/load.js';
import { maskSecret, redactSecrets } from '../utils/redact.js';

const GROQ_KEYS_URL = 'https://console.groq.com/keys';

function bold(text: string): string {
  return process.stdout.isTTY && !process.env.NO_COLOR ? `\u001B[1m${text}\u001B[0m` : text;
}

function orange(text: string): string {
  return process.stdout.isTTY && !process.env.NO_COLOR ? `\u001B[38;5;209m${text}\u001B[0m` : text;
}

function ask(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

/** Reads a secret character-by-character so the key never appears on screen. */
function askSecret(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;

    if (!stdin.isTTY) {
      // Piped input: read one line without echo control (input is not a terminal).
      let buffer = '';
      stdout.write(question);
      stdin.resume();
      stdin.setEncoding('utf8');
      const onData = (chunk: string): void => {
        buffer += chunk;
        const newline = buffer.indexOf('\n');
        if (newline === -1) return;
        stdin.off('data', onData);
        stdin.pause();
        resolve(buffer.slice(0, newline).replace(/\r$/, '').trim());
      };
      stdin.on('data', onData);
      return;
    }

    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';

    const cleanup = (): void => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
    };

    const onData = (chunk: string): void => {
      for (const char of chunk) {
        if (char === '\u0003') {
          cleanup();
          stdout.write('\n');
          reject(new Error('Setup cancelled.'));
          return;
        }
        if (char === '\r' || char === '\n' || char === '\u0004') {
          cleanup();
          stdout.write('\n');
          resolve(value.trim());
          return;
        }
        if (char === '\u007f' || char === '\b') {
          if (value.length > 0) {
            value = value.slice(0, -1);
            stdout.write('\b \b');
          }
          continue;
        }
        if (char >= ' ' && char !== '\u001b') {
          value += char;
          stdout.write('•');
        }
      }
    };

    stdin.on('data', onData);
  });
}

async function verifyKey(key: string): Promise<{ ok: boolean; detail: string }> {
  try {
    const response = await fetch('https://api.groq.com/openai/v1/models', {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) {
      const payload = (await response.json()) as { data?: unknown[] };
      const count = Array.isArray(payload.data) ? payload.data.length : 0;
      return { ok: true, detail: `key accepted · ${count} models available` };
    }
    if (response.status === 401) return { ok: false, detail: 'the key was rejected (401 Unauthorized)' };
    if (response.status === 403) return { ok: false, detail: 'the key is not permitted (403 Forbidden)' };
    return { ok: false, detail: `Groq returned HTTP ${response.status}` };
  } catch (error) {
    return {
      ok: false,
      detail: `could not reach Groq (${error instanceof Error ? error.message : String(error)})`,
    };
  }
}

/** Updates a .env file without disturbing unrelated lines. */
async function writeEnvKey(file: string, key: string): Promise<void> {
  let lines: string[] = [];
  try {
    const raw = await fs.readFile(file, 'utf8');
    lines = raw.split(/\r?\n/);
  } catch {
    lines = [];
  }
  const filtered = lines.filter((line) => !/^\s*(export\s+)?GROQ_API_KEY\s*=/.test(line));
  while (filtered.length > 0 && filtered[filtered.length - 1] === '') filtered.pop();
  filtered.push(`GROQ_API_KEY=${key}`);
  filtered.push('');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, filtered.join('\n'), { encoding: 'utf8', mode: 0o600 });
  try {
    await fs.chmod(file, 0o600);
  } catch {
    // Windows has no POSIX mode bits; NTFS inherits the user's profile ACL.
  }
}

export async function runSetup(): Promise<number> {
  const stateDir = getStateDir();
  const envFile = path.join(stateDir, '.env');
  const existing = process.env.GROQ_API_KEY?.trim();

  process.stdout.write(
    [
      '',
      orange('╭──────────────────────────────────────────────╮'),
      `${orange('│')}  ${bold('FABLE 5.2 setup')}                              ${orange('│')}`,
      `${orange('│')}  Groq API key · stored only in ~/.fable/.env  ${orange('│')}`,
      orange('╰──────────────────────────────────────────────╯'),
      '',
      `Create a key at ${GROQ_KEYS_URL} (it starts with gsk_).`,
      existing ? `A key is already configured: ${maskSecret(existing)}` : 'No Groq API key is configured yet.',
      '',
    ].join('\n'),
  );

  let key = '';
  try {
    key = await askSecret('Paste your Groq API key (input is hidden): ');
  } catch (error) {
    process.stdout.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 130;
  }

  if (!key) {
    if (existing) {
      process.stdout.write(`Keeping the existing key ${maskSecret(existing)}.\n`);
      return 0;
    }
    process.stdout.write('No key entered; setup cancelled.\n');
    return 1;
  }

  if (!key.startsWith('gsk_')) {
    process.stdout.write(
      `That does not look like a Groq key (${maskSecret(key)}). Groq keys start with "gsk_". Setup cancelled.\n`,
    );
    return 1;
  }

  process.stdout.write('Checking the key with Groq… ');
  const check = await verifyKey(key);
  process.stdout.write(`${check.ok ? 'ok' : 'failed'}\n`);
  process.stdout.write(`  ${check.detail}\n`);

  if (!check.ok) {
    const answer = await ask('Save it anyway? [y/N] ');
    if (!/^y(es)?$/i.test(answer)) {
      process.stdout.write('Nothing was saved.\n');
      return 1;
    }
  }

  await writeEnvKey(envFile, key);
  process.stdout.write(
    [
      '',
      `Saved to ${envFile}`,
      'The file is excluded from git. FABLE never logs or prints the key.',
      '',
      'Next steps:',
      '  fable --doctor       verify your installation',
      '  cd <your project>',
      '  fable                start the agent',
      '',
    ].join('\n'),
  );
  return 0;
}

export function setupError(error: unknown): string {
  return redactSecrets(
    error instanceof Error ? error.message : String(error),
    process.env.GROQ_API_KEY ? [process.env.GROQ_API_KEY] : [],
  );
}
