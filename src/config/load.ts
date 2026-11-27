import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { config as loadDotenv } from 'dotenv';
import {
  configSchema,
  partialConfigSchema,
  MODEL_CONTEXT_WINDOWS,
  type FableConfig,
  type PermissionMode,
} from './schema.js';
import { maskSecret, redactSecrets } from '../utils/redact.js';

export interface ConfigOverrides {
  model?: string;
  permissions?: PermissionMode;
  temperature?: number;
  maxTokens?: number;
  maxSteps?: number;
}

export interface LoadedConfig {
  config: FableConfig;
  apiKey: string | undefined;
  /** Per-user state (sessions, logs, user config). */
  stateDir: string;
  /** Per-project state (.fable inside the working directory). */
  projectStateDir: string;
  configSources: string[];
  warnings: string[];
}

export function getStateDir(): string {
  const override = process.env.FABLE_HOME?.trim();
  return override ? path.resolve(override) : path.join(os.homedir(), '.fable');
}

export function getProjectStateDir(cwd: string): string {
  return path.join(cwd, '.fable');
}

async function readJsonIfExists(file: string): Promise<unknown | undefined> {
  try {
    const raw = await fs.readFile(file, 'utf8');
    return JSON.parse(raw);
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code === 'ENOENT') return undefined;
    throw new Error(`Could not read config file ${file}: ${err.message}`);
  }
}

/**
 * Loads configuration with precedence:
 * defaults < user config < project config < environment < CLI overrides.
 */
export async function loadConfig(
  cwd: string,
  overrides: ConfigOverrides = {},
): Promise<LoadedConfig> {
  const warnings: string[] = [];
  const sources: string[] = [];
  const stateDir = getStateDir();
  const projectStateDir = getProjectStateDir(cwd);

  // .env: project first, then user-level (existing environment always wins).
  loadDotenv({ path: path.join(cwd, '.env'), quiet: true });
  loadDotenv({ path: path.join(stateDir, '.env'), quiet: true });

  let merged: Record<string, unknown> = {};

  const userConfigPath = path.join(stateDir, 'config.json');
  const userRaw = await readJsonIfExists(userConfigPath);
  if (userRaw !== undefined) {
    const parsed = partialConfigSchema.safeParse(userRaw);
    if (parsed.success) {
      merged = { ...merged, ...parsed.data };
      sources.push(userConfigPath);
    } else {
      warnings.push(`Ignoring invalid user config (${userConfigPath}): ${parsed.error.issues[0]?.message}`);
    }
  }

  const projectConfigPath = path.join(projectStateDir, 'config.json');
  const projectRaw = await readJsonIfExists(projectConfigPath);
  if (projectRaw !== undefined) {
    const parsed = partialConfigSchema.safeParse(projectRaw);
    if (parsed.success) {
      merged = { ...merged, ...parsed.data };
      sources.push(projectConfigPath);
    } else {
      warnings.push(`Ignoring invalid project config (${projectConfigPath}): ${parsed.error.issues[0]?.message}`);
    }
  }

  if (env('FABLE_MODEL')) merged.model = env('FABLE_MODEL');
  if (env('FABLE_BASE_URL')) merged.baseUrl = env('FABLE_BASE_URL');
  if (env('FABLE_TEMPERATURE')) merged.temperature = Number(env('FABLE_TEMPERATURE'));
  if (env('FABLE_MAX_TOKENS')) merged.maxTokens = Number(env('FABLE_MAX_TOKENS'));
  if (env('FABLE_MAX_STEPS')) merged.maxSteps = Number(env('FABLE_MAX_STEPS'));
  if (env('FABLE_CONTEXT_WINDOW')) merged.contextWindow = Number(env('FABLE_CONTEXT_WINDOW'));
  if (env('FABLE_PERMISSION_MODE')) merged.permissions = env('FABLE_PERMISSION_MODE');
  if (env('FABLE_THEME')) merged.theme = env('FABLE_THEME');

  if (overrides.model) merged.model = overrides.model;
  if (overrides.permissions) merged.permissions = overrides.permissions;
  if (overrides.temperature !== undefined) merged.temperature = overrides.temperature;
  if (overrides.maxTokens !== undefined) merged.maxTokens = overrides.maxTokens;
  if (overrides.maxSteps !== undefined) merged.maxSteps = overrides.maxSteps;

  const parsed = configSchema.safeParse(merged);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'config'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid FABLE configuration: ${detail}`);
  }
  const config = parsed.data;

  if (!MODEL_CONTEXT_WINDOWS[config.model]) {
    warnings.push(
      `Model "${config.model}" is not in the known model list. Verify it supports tool calling.`,
    );
  }
  const known = MODEL_CONTEXT_WINDOWS[config.model];
  if (known && config.contextWindow > known) {
    warnings.push(
      `Configured context window (${config.contextWindow}) exceeds the known limit for ${config.model} (${known}). Using ${known}.`,
    );
    config.contextWindow = known;
  }

  const apiKey = process.env.GROQ_API_KEY?.trim() || undefined;
  if (!apiKey) {
    warnings.push('GROQ_API_KEY is not set. Run `fable --setup` or add it to .env.');
  } else if (!apiKey.startsWith('gsk_')) {
    warnings.push(
      `GROQ_API_KEY does not look like a Groq key (${maskSecret(apiKey)}). Requests may fail.`,
    );
  }

  return { config, apiKey, stateDir, projectStateDir, configSources: sources, warnings };
}

function env(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

/** Persist a partial config to ~/.fable/config.json (never touches .env). */
export async function saveUserConfig(patch: Record<string, unknown>): Promise<string> {
  const stateDir = getStateDir();
  const file = path.join(stateDir, 'config.json');
  const existing = (await readJsonIfExists(file)) ?? {};
  const merged = { ...(typeof existing === 'object' && existing ? existing : {}), ...patch };
  const validated = partialConfigSchema.parse(merged);
  await fs.mkdir(stateDir, { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(validated, null, 2)}\n`, 'utf8');
  return file;
}

export async function saveProjectConfig(cwd: string, patch: Record<string, unknown>): Promise<string> {
  const dir = getProjectStateDir(cwd);
  const file = path.join(dir, 'config.json');
  let existing: Record<string, unknown> = {};
  try {
    const raw = await readJsonIfExists(file);
    if (raw && typeof raw === 'object') existing = raw as Record<string, unknown>;
  } catch {
    // Start fresh if the existing file is unreadable.
  }
  const validated = partialConfigSchema.parse({ ...existing, ...patch });
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(validated, null, 2)}\n`, 'utf8');
  return file;
}

export function sanitizeForDisplay(text: string): string {
  return redactSecrets(text, process.env.GROQ_API_KEY ? [process.env.GROQ_API_KEY] : []);
}
