import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { loadConfig, saveUserConfig, getProjectStateDir, getStateDir } from '../src/config/load.js';
import { configSchema, partialConfigSchema } from '../src/config/schema.js';
import { tempDir, removeDir, writeFile } from './helpers.js';

const ENV_KEYS = [
  'FABLE_HOME',
  'FABLE_MODEL',
  'FABLE_BASE_URL',
  'FABLE_TEMPERATURE',
  'FABLE_MAX_TOKENS',
  'FABLE_MAX_STEPS',
  'FABLE_CONTEXT_WINDOW',
  'FABLE_PERMISSION_MODE',
  'FABLE_THEME',
  'GROQ_API_KEY',
];

let cwd = '';
let home = '';

beforeEach(async () => {
  cwd = await tempDir('fable-config-cwd-');
  home = await tempDir('fable-config-home-');
  for (const key of ENV_KEYS) vi.stubEnv(key, '');
  vi.stubEnv('FABLE_HOME', home);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await removeDir(cwd);
  await removeDir(home);
});

describe('configuration', () => {
  it('applies documented defaults', () => {
    const config = configSchema.parse({});
    expect(config.model).toBe('openai/gpt-oss-120b');
    expect(config.baseUrl).toBe('https://api.groq.com/openai/v1');
    expect(config.permissions).toBe('ask');
    expect(config.maxTokens).toBe(8192);
    expect(config.costRates.input).toBeCloseTo(0.15);
  });

  it('resolves state directories from FABLE_HOME', () => {
    expect(getStateDir()).toBe(path.resolve(home));
    expect(getProjectStateDir(cwd)).toBe(path.join(cwd, '.fable'));
  });

  it('honours precedence: defaults < user < project < env < CLI', async () => {
    await fs.mkdir(home, { recursive: true });
    await fs.writeFile(
      path.join(home, 'config.json'),
      JSON.stringify({ model: 'user-model', temperature: 0.5 }),
      'utf8',
    );
    await writeFile(cwd, '.fable/config.json', JSON.stringify({ model: 'project-model', maxTokens: 2048 }));
    vi.stubEnv('FABLE_TEMPERATURE', '0.9');
    vi.stubEnv('GROQ_API_KEY', 'gsk_test_key_for_config_only');

    const loaded = await loadConfig(cwd, { model: 'cli-model' });
    expect(loaded.config.model).toBe('cli-model');
    expect(loaded.config.temperature).toBe(0.9);
    expect(loaded.config.maxTokens).toBe(2048);
    expect(loaded.apiKey).toBe('gsk_test_key_for_config_only');
    expect(loaded.configSources.some((source) => source.endsWith('config.json'))).toBe(true);
  });

  it('warns when the API key is missing or malformed', async () => {
    const missing = await loadConfig(cwd);
    expect(missing.apiKey).toBeUndefined();
    expect(missing.warnings.join(' ')).toMatch(/GROQ_API_KEY is not set/i);

    vi.stubEnv('GROQ_API_KEY', 'not-a-real-key');
    const malformed = await loadConfig(cwd);
    expect(malformed.warnings.join(' ')).toMatch(/does not look like a Groq key/i);
  });

  it('rejects invalid CLI overrides with a readable error', async () => {
    await expect(loadConfig(cwd, { temperature: 5 })).rejects.toThrow(/temperature/i);
  });

  it('ignores invalid config files instead of crashing', async () => {
    await writeFile(cwd, '.fable/config.json', JSON.stringify({ unknownKey: true }));
    const loaded = await loadConfig(cwd);
    expect(loaded.warnings.join(' ')).toMatch(/Ignoring invalid project config/i);
    expect(loaded.config.model).toBe('openai/gpt-oss-120b');
  });

  it('caps contextWindow at the known limit for the model', async () => {
    await writeFile(cwd, '.fable/config.json', JSON.stringify({ contextWindow: 999_999 }));
    const loaded = await loadConfig(cwd);
    expect(loaded.config.contextWindow).toBe(131_072);
    expect(loaded.warnings.join(' ')).toMatch(/exceeds the known limit/i);
  });

  it('saves user config atomically without touching .env', async () => {
    const file = await saveUserConfig({ model: 'llama-3.3-70b-versatile', theme: 'amber' });
    expect(file).toBe(path.join(home, 'config.json'));
    const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, unknown>;
    expect(parsed.model).toBe('llama-3.3-70b-versatile');
    expect(parsed.theme).toBe('amber');
    const loaded = await loadConfig(cwd);
    expect(loaded.config.theme).toBe('amber');
  });

  it('rejects unknown keys in partial config files', () => {
    const result = partialConfigSchema.safeParse({ nope: 1 });
    expect(result.success).toBe(false);
  });
});
