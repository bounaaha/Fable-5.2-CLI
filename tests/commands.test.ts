import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import { Session } from '../src/core/session.js';
import { createCommandRegistry, tokenize } from '../src/commands/index.js';
import { tempDir, removeDir, testConfig } from './helpers.js';
import type { NoticeLevel } from '../src/core/session.js';

let dir = '';
let session: Session;
let registry: ReturnType<typeof createCommandRegistry>;
let notices: Array<{ text: string; level: NoticeLevel }>;
let cleared = 0;
let exited = 0;

const REQUIRED = [
  'help',
  'init',
  'add-dir',
  'agents',
  'clear',
  'compact',
  'model',
  'config',
  'cost',
  'status',
  'doctor',
  'memory',
  'plan',
  'review',
  'test',
  'commit',
  'exit',
];

beforeEach(async () => {
  dir = await tempDir('fable-commands-');
  session = new Session({
    cwd: dir,
    config: testConfig(),
    stateDir: `${dir}-state`,
    projectStateDir: `${dir}/.fable`,
    persist: false,
  });
  registry = createCommandRegistry();
  notices = [];
  cleared = 0;
  exited = 0;
  session.events.on('notice', (notice) => notices.push(notice));
});

afterEach(async () => {
  await fs.rm(`${dir}-state`, { recursive: true, force: true });
  await removeDir(dir);
});

const ui = {
  clearTranscript: () => {
    cleared += 1;
  },
  exit: () => {
    exited += 1;
  },
};

const run = (input: string) => registry.execute(input, session, ui);

describe('slash commands', () => {
  it('registers every documented command', () => {
    const names = registry.list().map((command) => command.name);
    for (const required of REQUIRED) {
      expect(names, `missing /${required}`).toContain(required);
    }
  });

  it('prints grouped help with keyboard shortcuts', async () => {
    expect(await run('/help')).toBe(true);
    const text = notices.map((notice) => notice.text).join('\n');
    expect(text).toContain('FABLE 5.2');
    expect(text).toContain('/init');
    expect(text).toContain('/commit');
    expect(text).toContain('Ctrl+C');
  });

  it('shows details for a single command', async () => {
    await run('/help commit');
    expect(notices.at(-1)?.text).toContain('/commit');
    expect(notices.at(-1)?.text).toMatch(/approval/i);
  });

  it('suggests close matches for a typo', async () => {
    await run('/hel');
    const text = notices.at(-1)?.text ?? '';
    expect(text).toMatch(/Unknown command \/hel/);
    expect(text).toMatch(/\/help/);
  });

  it('does not treat normal text as a command', async () => {
    expect(await run('build me an app')).toBe(false);
  });

  it('reports costs before any API call', async () => {
    await run('/cost');
    const text = notices.map((notice) => notice.text).join('\n');
    expect(text).toMatch(/No API calls yet/);
    expect(text).toContain('Context:');
  });

  it('changes and reports the permission mode', async () => {
    await run('/permissions autonomous');
    expect(session.broker.mode).toBe('autonomous');
    await run('/permissions');
    expect(notices.map((notice) => notice.text).join('\n')).toContain('Permission mode: autonomous');
    await run('/permissions nonsense');
    expect(notices.at(-1)?.level).toBe('error');
  });

  it('switches models and warns for unknown ones', async () => {
    await run('/model llama-3.3-70b-versatile');
    expect(session.config.model).toBe('llama-3.3-70b-versatile');
    await run('/model some/unknown-model');
    expect(session.config.model).toBe('some/unknown-model');
    expect(notices.at(-1)?.level).toBe('warn');
    expect(notices.at(-1)?.text).toMatch(/not in FABLE’s known list|not in FABLE's known list/);
  });

  it('shows configuration and edits safe values', async () => {
    await run('/config');
    expect(notices.at(-1)?.text).toContain('openai/gpt-oss-120b');

    await run('/config set temperature 0.7');
    expect(session.config.temperature).toBe(0.7);

    await run('/config set cost.output 1.25');
    expect(session.config.costRates.output).toBe(1.25);

    await run('/config set temperature 9');
    expect(notices.at(-1)?.level).toBe('error');
    expect(session.config.temperature).toBe(0.7);
  });

  it('clears the transcript and conversation', async () => {
    await run('/clear');
    expect(cleared).toBe(1);
    expect(session.messageCount()).toBe(0);
  });

  it('lists agents and shares one model across them', async () => {
    await run('/agents');
    const text = notices.at(-1)?.text ?? '';
    for (const agent of ['coder', 'debugger', 'researcher', 'architect', 'reviewer', 'tester']) {
      expect(text).toContain(agent);
    }
    expect(text).toMatch(/same model/i);

    await run('/agents show tester');
    expect(notices.at(-1)?.text).toContain('Tester');
  });

  it('explains memory locations', async () => {
    await run('/memory');
    const text = notices.at(-1)?.text ?? '';
    expect(text).toContain('FABLE.md');
    expect(text).toContain('memory.json');
  });

  it('adds and removes a memory entry', async () => {
    await run('/memory add decision Use Zod for config validation');
    expect(session.memory.all().some((entry) => entry.text.includes('Use Zod'))).toBe(true);
    await run('/memory forget 1');
    expect(session.memory.all().some((entry) => entry.text.includes('Use Zod'))).toBe(false);
  });

  it('exits through the UI', async () => {
    await run('/exit');
    expect(exited).toBe(1);
  });

  it('requires a task for /plan', async () => {
    await run('/plan');
    expect(notices.at(-1)?.level).toBe('warn');
    expect(notices.at(-1)?.text).toMatch(/Usage: \/plan/);
  });

  it('handles quoted arguments', () => {
    expect(tokenize('a "b c" d')).toEqual(['a', 'b c', 'd']);
    expect(tokenize("a 'b c'")).toEqual(['a', 'b c']);
    expect(tokenize('a b\\ c')).toEqual(['a', 'b c']);
    expect(tokenize('  spaced   out  ')).toEqual(['spaced', 'out']);
  });
});
