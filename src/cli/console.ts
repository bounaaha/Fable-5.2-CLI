import type { Session } from '../core/session.js';
import type { CommandUI } from '../commands/index.js';

const ANSI = {
  reset: '\u001B[0m',
  bold: '\u001B[1m',
  dim: '\u001B[2m',
  orange: '\u001B[38;5;209m',
  green: '\u001B[38;5;114m',
  red: '\u001B[38;5;203m',
  yellow: '\u001B[38;5;179m',
  gray: '\u001B[38;5;245m',
  white: '\u001B[38;5;252m',
};

function useColor(): boolean {
  if (process.env.NO_COLOR) return false;
  if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0') return true;
  return Boolean(process.stdout.isTTY);
}

export interface ConsoleRenderer {
  /** Prints buffered assistant text and detaches listeners. */
  stop(): void;
  /** Timestamped path for JSON output. */
  collected(): { assistant: string[]; tools: Array<{ name: string; ok: boolean; durationMs: number }>; notices: string[] };
}

/**
 * Renders a session to plain stdout for non-interactive mode.
 * Keeps stdout clean for JSON mode by suppressing human output.
 */
export function attachConsoleRenderer(session: Session, options: { json?: boolean; quiet?: boolean } = {}): ConsoleRenderer {
  const color = useColor() && !options.json;
  const paint = (text: string, tone: keyof typeof ANSI): string => (color ? `${ANSI[tone]}${text}${ANSI.reset}` : text);
  const assistant: string[] = [];
  const tools: Array<{ name: string; ok: boolean; durationMs: number }> = [];
  const notices: string[] = [];
  let streaming = false;
  let wroteText = false;

  const write = (text: string): void => {
    if (options.json || options.quiet) return;
    process.stdout.write(text);
  };

  const offs: Array<() => void> = [];

  if (!options.json && !options.quiet) {
    offs.push(
      session.events.on('assistant-start', () => {
        streaming = true;
        wroteText = false;
        write(`\n${paint('❯', 'orange')} ${paint('FABLE', 'bold')}\n`);
      }),
    );

    offs.push(
      session.events.on('text-delta', (delta) => {
        wroteText = true;
        write(delta);
      }),
    );

    offs.push(
      session.events.on('assistant-end', (info) => {
        streaming = false;
        if (info.text.trim()) assistant.push(info.text.trim());
        if (wroteText) write('\n');
        if (info.aborted) write(`${paint('(stopped)', 'gray')}\n`);
      }),
    );

    offs.push(
      session.events.on('tool-start', (event) => {
        const risk = event.risk === 'dangerous' ? paint(' dangerous', 'red') : '';
        write(`${paint('  ⚙', 'gray')} ${event.summary}${risk}\n`);
      }),
    );

    offs.push(
      session.events.on('tool-end', (event) => {
        tools.push({ name: event.name, ok: event.ok, durationMs: event.durationMs });
        const mark = event.denied ? paint('!', 'yellow') : event.ok ? paint('✓', 'green') : paint('✗', 'red');
        write(`  ${mark} ${paint(`${event.durationMs}ms`, 'gray')}\n`);
      }),
    );
  } else {
    offs.push(session.events.on('assistant-end', (info) => {
      if (info.text.trim()) assistant.push(info.text.trim());
    }));
    offs.push(session.events.on('tool-end', (event) => {
      tools.push({ name: event.name, ok: event.ok, durationMs: event.durationMs });
    }));
  }

  offs.push(
    session.events.on('notice', (notice) => {
      notices.push(notice.text);
      if (options.json || options.quiet) return;
      const tone = notice.level === 'error' ? 'red' : notice.level === 'warn' ? 'yellow' : notice.level === 'success' ? 'green' : 'gray';
      const mark = notice.level === 'error' ? '✗' : notice.level === 'warn' ? '!' : notice.level === 'success' ? '✓' : 'ℹ';
      const body = notice.text
        .split(/\r?\n/)
        .map((line, index) => (index === 0 ? line : `  ${line}`))
        .join('\n');
      write(`\n${paint(mark, tone)} ${paint(body, tone === 'gray' ? 'gray' : tone)}\n`);
    }),
  );

  return {
    stop() {
      if (streaming && !options.json && !options.quiet) write('\n');
      for (const off of offs) off();
    },
    collected: () => ({ assistant, tools, notices }),
  };
}

/** CommandUI used outside Ink (doctor, scripted commands). */
export function createConsoleUI(): CommandUI {
  return {
    clearTranscript() {
      // Nothing to clear in a single-shot console.
    },
    exit() {
      process.exitCode = 0;
    },
  };
}

export function printHeader(text: string): void {
  if (!useColor()) {
    process.stdout.write(`\n${text}\n`);
    return;
  }
  process.stdout.write(`\n${ANSI.bold}${ANSI.orange}${text}${ANSI.reset}\n`);
}
