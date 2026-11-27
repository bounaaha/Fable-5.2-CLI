#!/usr/bin/env node
import React from 'react';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { render } from 'ink';

import { parseArgs, helpText } from './args.js';
import { runSetup, setupError } from './setup.js';
import { attachConsoleRenderer, createConsoleUI, printHeader } from './console.js';
import { loadConfig } from '../config/load.js';
import { createSession, type Session } from '../core/session.js';
import { createCommandRegistry, type CommandRegistry } from '../commands/index.js';
import { App } from '../ui/App.js';
import { VERSION } from '../ui/logos.js';
import { formatMoney } from '../utils/text.js';

const isTty = Boolean(process.stdin.isTTY && process.stdout.isTTY);

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const args = parseArgs(argv);

  if (args.help) {
    process.stdout.write(`${helpText()}\n`);
    return 0;
  }
  if (args.version) {
    process.stdout.write(`FABLE ${VERSION}\n`);
    return 0;
  }
  if (args.errors.length > 0) {
    for (const error of args.errors) process.stderr.write(`error: ${error}\n`);
    return 1;
  }
  if (args.setup) {
    return runSetup();
  }

  const cwd = path.resolve(args.cwd ?? process.cwd());
  try {
    const stat = await fs.stat(cwd);
    if (!stat.isDirectory()) {
      process.stderr.write(`error: ${cwd} is not a directory.\n`);
      return 1;
    }
  } catch {
    process.stderr.write(`error: directory does not exist: ${cwd}\n`);
    return 1;
  }

  let loaded;
  try {
    loaded = await loadConfig(cwd, {
      ...(args.model ? { model: args.model } : {}),
      ...(args.permissionMode ? { permissions: args.permissionMode } : {}),
    });
  } catch (error) {
    process.stderr.write(`error: ${setupError(error)}\n`);
    return 1;
  }

  for (const warning of loaded.warnings) {
    if (args.json) continue;
    process.stderr.write(`! ${warning}\n`);
  }

  const sessionOptions = {
    cwd,
    config: loaded.config,
    stateDir: loaded.stateDir,
    projectStateDir: loaded.projectStateDir,
    ...(loaded.apiKey ? { apiKey: loaded.apiKey } : {}),
  };

  if (args.doctor) {
    return runDoctor(sessionOptions);
  }

  if (args.printMode || !isTty) {
    return runPrint(args.print, sessionOptions, { json: args.json, yes: args.yes, tty: isTty });
  }

  return runInteractive(sessionOptions, args.noAnimation);
}

type SessionOptions = Parameters<typeof createSession>[0];

async function runDoctor(options: SessionOptions): Promise<number> {
  const { session, warnings } = await createSession(options);
  for (const warning of warnings) process.stderr.write(`! ${warning}\n`);
  const renderer = attachConsoleRenderer(session);
  const commands = createCommandRegistry();
  printHeader('FABLE 5.2 · doctor');
  try {
    await commands.execute('/doctor', session, createConsoleUI());
  } finally {
    renderer.stop();
    await session.dispose();
  }
  return 0;
}

async function runPrint(
  prompt: string | undefined,
  options: SessionOptions,
  settings: { json: boolean; yes: boolean; tty: boolean },
): Promise<number> {
  let task = prompt?.trim() ?? '';

  if (!task) {
    if (settings.tty) {
      process.stderr.write(
        'error: no task provided. Try `fable -p "explain this project"` or run `fable` for the interactive agent.\n',
      );
      return 1;
    }
    task = (await readStdin()).trim();
  }

  if (!task) {
    process.stderr.write('error: empty task.\n');
    return 1;
  }

  const { session, warnings } = await createSession(options);
  if (!settings.json) {
    for (const warning of warnings) process.stderr.write(`! ${warning}\n`);
  }

  if (!session.provider) {
    process.stderr.write(
      'error: GROQ_API_KEY is not configured. Run `fable --setup`, or add GROQ_API_KEY to .env.\n',
    );
    return 1;
  }

  const renderer = attachConsoleRenderer(session, { json: settings.json });
  let errorNotices = 0;
  const offNotice = session.events.on('notice', (notice) => {
    if (notice.level === 'error') errorNotices += 1;
  });

  // Non-interactive permission policy:
  // - dangerous/always-ask actions are never auto-approved
  // - --yes allows only safe actions
  // - without --yes, ask mode denies everything
  session.setPermissionHandler(async (request) => {
    if (request.risk === 'dangerous' || request.alwaysAsk) {
      return { allow: false, remember: false };
    }
    return { allow: settings.yes, remember: false };
  });

  const onSigint = (): void => {
    session.abort();
  };
  process.on('SIGINT', onSigint);

  try {
    if (!settings.json) {
      printHeader(`FABLE 5.2 · ${session.config.model} · ${session.broker.mode}`);
    }
    await session.send(task);
  } finally {
    process.off('SIGINT', onSigint);
    offNotice();
    renderer.stop();
  }

  const collected = renderer.collected();
  if (settings.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: errorNotices === 0,
          cwd: session.cwd,
          model: session.config.model,
          permissionMode: session.broker.mode,
          text: collected.assistant.join('\n\n'),
          tools: collected.tools,
          notices: collected.notices,
          usage: session.usage.totals,
          costUsd: Number(session.usage.cost(session.config).toFixed(6)),
        },
        null,
        2,
      )}\n`,
    );
  } else {
    const totals = session.usage.totals;
    process.stdout.write(
      `\n${formatMoney(session.usage.cost(session.config))} · ${totals.totalTokens.toLocaleString()} tokens · ${totals.calls} call(s)\n`,
    );
  }

  await session.dispose();
  return errorNotices === 0 ? 0 : 1;
}

async function runInteractive(options: SessionOptions, noAnimation: boolean): Promise<number> {
  const { session, warnings } = await createSession(options);
  const commands: CommandRegistry = createCommandRegistry();

  for (const warning of warnings) {
    if (/Groq API key/i.test(warning)) continue;
    session.emitNotice(warning, 'warn');
  }
  if (!session.provider) {
    session.emitNotice(
      'GROQ_API_KEY is not configured. Run `fable --setup` in another terminal, then restart FABLE.',
      'error',
    );
  }

  const instance = render(
    React.createElement(App, { session, commands, noAnimation }),
    { exitOnCtrlC: false },
  );

  const cleanup = async (): Promise<void> => {
    await session.dispose();
  };
  process.once('SIGINT', () => {
    session.abort();
  });
  process.once('SIGTERM', () => {
    void cleanup();
  });

  try {
    await instance.waitUntilExit();
  } finally {
    await cleanup();
  }
  return 0;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString('utf8');
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`FABLE crashed: ${setupError(error)}\n`);
    if (process.env.FABLE_DEBUG) {
      process.stderr.write(`${error instanceof Error ? (error.stack ?? '') : ''}\n`);
    }
    process.exitCode = 1;
  });

export type { Session };
