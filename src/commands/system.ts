import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { SlashCommand } from './types.js';
import { configSchema, KNOWN_MODELS, PERMISSION_MODES, type PermissionMode } from '../config/schema.js';
import { saveUserConfig } from '../config/load.js';
import { maskSecret } from '../utils/redact.js';
import { runProcess, shellInvocation } from '../utils/process.js';
import { currentBranch } from '../tools/git.js';
import { formatMoney, pluralize } from '../utils/text.js';
import { listBackground } from '../utils/process.js';
import { modelDisplayName } from '../utils/model.js';
import { resolveProfile } from '../models/model-registry.js';

function table(pairs: Array<[string, string]>): string {
  const width = Math.max(...pairs.map(([key]) => key.length)) + 2;
  return pairs.map(([key, value]) => `${key.padEnd(width)}${value}`).join('\n');
}

export const clearCommand: SlashCommand = {
  name: 'clear',
  aliases: ['reset'],
  description: 'Clear conversation history and free context.',
  category: 'session',
  handler: (ctx) => {
    ctx.ui.clearTranscript();
    ctx.session.clear({ keepUsage: true });
  },
};

export const compactCommand: SlashCommand = {
  name: 'compact',
  description: 'Summarize conversation history while keeping key context.',
  usage: '[instructions]',
  category: 'session',
  handler: async (ctx) => {
    const summary = await ctx.session.compact({
      ...(ctx.args ? { instructions: ctx.args } : {}),
    });
    if (summary) {
      ctx.session.emitNotice(`Summary kept in context:\n\n${summary.slice(0, 3000)}`, 'info');
    }
  },
};

export const costCommand: SlashCommand = {
  name: 'cost',
  description: 'Show token usage and estimated API cost.',
  category: 'session',
  handler: (ctx) => {
    const { session } = ctx;
    const totals = session.usage.totals;
    const context = session.contextUsage();
    const lines: string[] = ['Token usage'];
    if (totals.calls === 0) {
      lines.push('No API calls yet in this session.');
    } else {
      lines.push(session.usage.summary(session.config));
      const models = Object.entries(session.usage.byModel);
      if (models.length > 1) {
        lines.push('', 'By model:');
        for (const [model, usage] of models) {
          lines.push(`  ${model}: ${usage.calls} calls, ${usage.totalTokens.toLocaleString()} tokens`);
        }
      }
    }
    lines.push(
      '',
      `Context: ${context.used.toLocaleString()} / ${context.budget.toLocaleString()} tokens (${context.percent}%)`,
      `Messages: ${session.messageCount()}`,
      '',
      'Cost is an estimate based on configurable Groq rates, not an invoice.',
    );
    session.emitNotice(lines.join('\n'), 'info');
  },
};

export const statusCommand: SlashCommand = {
  name: 'status',
  description: 'Show agent status, API connection and current project.',
  category: 'session',
  handler: async (ctx) => {
    const { session } = ctx;
    let api = 'not configured';
    if (session.provider) {
      try {
        const started = Date.now();
        const models = await session.provider.listModels(AbortSignal.timeout(10_000));
        api = `connected · ${models.models.length} models · ${Date.now() - started}ms`;
      } catch (error) {
        api = `error: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    const branch = await currentBranch(session.cwd).catch(() => undefined);
    const context = session.contextUsage();
    const background = listBackground();
    const memoryCount = session.memory.all().length;

    const text = table([
      ['Working directory', session.cwd],
      ['Model', `${modelDisplayName(session.config.model)} (${session.config.model})`],
      ['Permission mode', session.broker.mode],
      ['Groq API', api],
      ['Git branch', branch ?? 'not a git repository'],
      ['Messages', String(session.messageCount())],
      ['Context', `${context.used.toLocaleString()} / ${context.budget.toLocaleString()} tokens (${context.percent}%)`],
      ['Session cost', `${formatMoney(session.usage.cost(session.config))} estimated`],
      ['Extra roots', session.guard.approvedRoots.slice(1).join(', ') || 'none'],
      ['Project memory', `${pluralize(memoryCount, 'entry', 'entries')}${session.memory.hasInstructions() ? ' + FABLE.md' : ''}`],
      ['Background jobs', `${background.length} running`],
      ['Session file', session.sessionFile],
      ['Status', session.status],
    ]);
    session.emitNotice(`FABLE 5.2 status\n\n${text}`, 'info');
  },
};

export const exitCommand: SlashCommand = {
  name: 'exit',
  aliases: ['quit', 'q'],
  description: 'Exit FABLE.',
  category: 'session',
  handler: (ctx) => {
    ctx.ui.exit();
  },
};

export const modelCommand: SlashCommand = {
  name: 'model',
  description: 'Show or change the configured Groq model.',
  usage: '[id | list]',
  category: 'config',
  handler: async (ctx) => {
    const { session } = ctx;
    const arg = ctx.args.trim();

    if (!arg) {
      session.requestModelPicker();
      const lines = [`Current model profile: ${session.profile.displayName}`, `Backend: ${session.provider?.name ?? 'none'} · ${session.config.model}`, '', 'Known tool-capable models:'];
      for (const model of KNOWN_MODELS) {
        const marker = model.id === session.config.model ? '*' : ' ';
        lines.push(`${marker} ${model.id.padEnd(42)} ${model.label} — ${model.note}`);
      }
      lines.push('', 'Switch with /model <id>. Fetch this account’s model list with /model list.', 'Model changes last for this session; /config save persists them.');
      session.emitNotice(lines.join('\n'), 'info');
      return;
    }

    if (arg === 'list') {
      if (!session.provider) {
        session.emitNotice('GROQ_API_KEY is not configured.', 'error');
        return;
      }
      try {
        const models = await session.provider.listModels(AbortSignal.timeout(15_000));
        const ids = models.models.map((m) => m.id).sort();
        const lines = ids.map((id) => `${id === session.config.model ? '*' : ' '} ${id}`);
        session.emitNotice(`Models available on this key (${ids.length}):\n\n${lines.join('\n')}\n\nNot every model supports tool calling.`, 'info');
      } catch (error) {
        session.emitNotice(`Could not fetch models: ${error instanceof Error ? error.message : String(error)}`, 'error');
      }
      return;
    }

    const model = arg.split(/\s+/)[0]!;
    const profile = resolveProfile(model);
    if (profile) {
      session.setProfile(profile.id);
      return;
    }
    const known = KNOWN_MODELS.find((m) => m.id === model);
    session.setModel(model);
    if (!known) {
      session.emitNotice(
        `Model "${model}" is not in FABLE’s known list. If it does not support tool calling, agent features will fail.`,
        'warn',
      );
    }
  },
};

const EDITABLE_KEYS = [
  'model',
  'baseUrl',
  'temperature',
  'maxTokens',
  'maxSteps',
  'contextWindow',
  'permissions',
  'theme',
  'requestTimeoutMs',
  'commandTimeoutMs',
  'maxRetries',
] as const;

export const configCommand: SlashCommand = {
  name: 'config',
  description: 'Show configuration or change a setting.',
  usage: '[show | set <key> <value> | save | path]',
  category: 'config',
  handler: async (ctx) => {
    const { session } = ctx;
    const sub = (ctx.argv[0] ?? 'show').toLowerCase();

    if (sub === 'show') {
      const c = session.config;
      const text = table([
        ['model', `${modelDisplayName(c.model)} (${c.model})`],
        ['baseUrl', c.baseUrl],
        ['temperature', String(c.temperature)],
        ['maxTokens', String(c.maxTokens)],
        ['maxSteps', String(c.maxSteps)],
        ['contextWindow', String(c.contextWindow)],
        ['permissions', c.permissions],
        ['theme', c.theme],
        ['requestTimeoutMs', String(c.requestTimeoutMs)],
        ['commandTimeoutMs', String(c.commandTimeoutMs)],
        ['maxRetries', String(c.maxRetries)],
        ['cost.input', `$${c.costRates.input}/M tokens`],
        ['cost.output', `$${c.costRates.output}/M tokens`],
        ['cost.cachedInput', `$${c.costRates.cachedInput}/M tokens`],
        ['GROQ_API_KEY', maskSecret(process.env.GROQ_API_KEY)],
      ]);
      const sources = session.provider ? 'provider ready' : 'provider not configured';
      session.emitNotice(`Configuration (${sources})\n\n${text}\n\nChange with /config set <key> <value>, persist with /config save.`, 'info');
      return;
    }

    if (sub === 'path') {
      session.emitNotice(
        [
          `User config: ${path.join(session.stateDir, 'config.json')}`,
          `Project config: ${path.join(session.projectStateDir, 'config.json')}`,
          `Project settings: ${session.settingsFile}`,
          `Environment: GROQ_API_KEY, FABLE_* variables`,
        ].join('\n'),
        'info',
      );
      return;
    }

    if (sub === 'save') {
      try {
        const file = await saveUserConfig(session.config as unknown as Record<string, unknown>);
        session.emitNotice(`Saved configuration to ${file}.`, 'success');
      } catch (error) {
        session.emitNotice(`Could not save config: ${error instanceof Error ? error.message : String(error)}`, 'error');
      }
      return;
    }

    if (sub === 'set') {
      const key = ctx.argv[1];
      const value = ctx.argv.slice(2).join(' ');
      if (!key || !value) {
        session.emitNotice(`Usage: /config set <key> <value>\nEditable keys: ${EDITABLE_KEYS.join(', ')}, cost.input, cost.output, cost.cachedInput`, 'warn');
        return;
      }
      if (key === 'model') {
        session.setModel(value);
        return;
      }
      if (key === 'permissions') {
        if (!PERMISSION_MODES.includes(value as PermissionMode)) {
          session.emitNotice(`Permission mode must be one of: ${PERMISSION_MODES.join(', ')}`, 'error');
          return;
        }
        session.setPermissionMode(value as PermissionMode);
        return;
      }
      if (key.startsWith('cost.')) {
        const rateKey = key.slice(5);
        if (!['input', 'output', 'cachedInput'].includes(rateKey)) {
          session.emitNotice('Cost keys: cost.input, cost.output, cost.cachedInput', 'error');
          return;
        }
        const rate = Number(value);
        if (!Number.isFinite(rate) || rate < 0) {
          session.emitNotice('Cost rate must be a non-negative number (USD per 1M tokens).', 'error');
          return;
        }
        (session.config.costRates as unknown as Record<string, number>)[rateKey] = rate;
        session.emitNotice(`cost.${rateKey} set to $${rate}/M tokens.`, 'success');
        return;
      }
      if (!EDITABLE_KEYS.includes(key as (typeof EDITABLE_KEYS)[number])) {
        session.emitNotice(`Unknown setting "${key}". Editable: ${EDITABLE_KEYS.join(', ')}`, 'error');
        return;
      }
      const numeric = ['temperature', 'maxTokens', 'maxSteps', 'contextWindow', 'requestTimeoutMs', 'commandTimeoutMs', 'maxRetries'].includes(key);
      const parsedValue: unknown = numeric ? Number(value) : value;
      const candidate = { [key]: parsedValue };
      const validated = configSchema.partial().safeParse(candidate);
      if (!validated.success) {
        session.emitNotice(validated.error.issues.map((i) => i.message).join('; '), 'error');
        return;
      }
      if (key === 'temperature') session.setTemperature(Number(parsedValue));
      else if (key === 'maxTokens') session.setMaxTokens(Number(parsedValue));
      (session.config as unknown as Record<string, unknown>)[key] = parsedValue;
      session.emitNotice(`${key} set to ${String(parsedValue)} for this session. /config save persists it.`, 'success');
      return;
    }

    session.emitNotice('Usage: /config [show | set <key> <value> | save | path]', 'warn');
  },
};

export const permissionsCommand: SlashCommand = {
  name: 'permissions',
  description: 'Show or change the permission mode.',
  usage: '[readonly | ask | autonomous]',
  category: 'config',
  handler: (ctx) => {
    const { session } = ctx;
    const mode = ctx.argv[0]?.toLowerCase();
    if (!mode) {
      const history = session.broker.history.slice(-6).reverse();
      const lines = [
        `Permission mode: ${session.broker.mode}`,
        '',
        'readonly     inspect files only',
        'ask          approve every write and command (default)',
        'autonomous   safe writes/commands run unattended; dangerous actions, installs and secrets still ask',
        '',
        'Dangerous actions always require explicit approval, in every mode.',
      ];
      if (history.length) {
        lines.push('', 'Recent decisions:');
        for (const entry of history) {
          lines.push(`  ${entry.allowed ? '✓' : '✗'} ${entry.request.risk.padEnd(9)} ${entry.request.action}`);
        }
      }
      session.emitNotice(lines.join('\n'), 'info');
      return;
    }
    if (!PERMISSION_MODES.includes(mode as PermissionMode)) {
      session.emitNotice(`Permission mode must be one of: ${PERMISSION_MODES.join(', ')}`, 'error');
      return;
    }
    session.setPermissionMode(mode as PermissionMode);
  },
};

export const addDirCommand: SlashCommand = {
  name: 'add-dir',
  description: 'Add another working directory that FABLE may access.',
  usage: '<directory>',
  category: 'agent',
  handler: async (ctx) => {
    const { session } = ctx;
    if (!ctx.args) {
      const roots = session.guard.approvedRoots;
      session.emitNotice(
        `Approved directories:\n${roots.map((root, index) => `  ${index === 0 ? '*' : ' '} ${root}`).join('\n')}\n\nAdd one with /add-dir C:\\path\\to\\project`,
        'info',
      );
      return;
    }
    try {
      const resolved = await session.addRoot(ctx.args.replace(/^"|"$/g, ''));
      session.emitNotice(`Added ${resolved}. Tools can now access it; it is remembered for this project.`, 'success');
    } catch (error) {
      session.emitNotice(error instanceof Error ? error.message : String(error), 'error');
    }
  },
};

export const doctorCommand: SlashCommand = {
  name: 'doctor',
  description: 'Diagnose installation and configuration problems.',
  category: 'config',
  handler: async (ctx) => {
    const { session } = ctx;
    session.emitNotice('Running diagnostics…', 'info');
    const checks: Array<{ status: 'pass' | 'warn' | 'fail'; label: string; detail: string; fix?: string }> = [];

    const [major, minor] = process.versions.node.split('.').map(Number);
    const nodeOk = (major ?? 0) > 20 || ((major ?? 0) === 20 && (minor ?? 0) >= 11);
    checks.push({
      status: nodeOk ? 'pass' : 'fail',
      label: 'Node.js',
      detail: `v${process.versions.node}`,
      fix: 'Install Node.js 20.11 or newer from https://nodejs.org',
    });

    checks.push({
      status: 'pass',
      label: 'Platform',
      detail: `${os.type()} ${os.release()} · ${process.arch}`,
    });

    const key = process.env.GROQ_API_KEY?.trim();
    checks.push({
      status: key ? (key.startsWith('gsk_') ? 'pass' : 'warn') : 'fail',
      label: 'GROQ_API_KEY',
      detail: key ? `${maskSecret(key)} (${key.startsWith('gsk_') ? 'format ok' : 'unexpected format'})` : 'not set',
      fix: 'Create a key at https://console.groq.com/keys and add GROQ_API_KEY to fable/.env',
    });

    checks.push({
      status: session.provider ? 'pass' : 'fail',
      label: 'Provider',
      detail: session.provider ? `Groq · ${session.config.model}` : 'not configured',
      fix: 'A valid GROQ_API_KEY is required.',
    });

    if (session.provider) {
      try {
        const started = Date.now();
        const models = await session.provider.listModels(AbortSignal.timeout(12_000));
        const available = models.models.some((m) => m.id === session.config.model);
        checks.push({
          status: available ? 'pass' : 'warn',
          label: 'Groq API',
          detail: `reachable in ${Date.now() - started}ms · ${models.models.length} models${available ? '' : ` · ${session.config.model} not listed`}`,
          fix: available ? undefined : 'Run /model list and choose a model available to this key.',
        });
      } catch (error) {
        checks.push({
          status: 'fail',
          label: 'Groq API',
          detail: error instanceof Error ? error.message : String(error),
          fix: 'Check your network, proxy, and API key, then retry.',
        });
      }
    }

    try {
      await fs.mkdir(session.projectStateDir, { recursive: true });
      const probe = path.join(session.projectStateDir, '.doctor-probe');
      await fs.writeFile(probe, 'ok', 'utf8');
      await fs.rm(probe, { force: true });
      checks.push({ status: 'pass', label: 'Project writable', detail: session.cwd });
    } catch (error) {
      checks.push({
        status: 'fail',
        label: 'Project writable',
        detail: error instanceof Error ? error.message : String(error),
        fix: 'Choose a directory you own, or fix folder permissions.',
      });
    }

    const git = await runProcess('git', ['--version'], { cwd: session.cwd, timeoutMs: 8000 });
    checks.push({
      status: git.code === 0 ? 'pass' : 'warn',
      label: 'Git',
      detail: git.code === 0 ? git.output.trim() : 'not found',
      fix: 'Install Git for Windows to use /commit and repository features.',
    });

    if (process.platform === 'win32') {
      const ps = await runProcess(...(() => {
        const invocation = shellInvocation('$PSVersionTable.PSVersion.ToString()');
        return [invocation.file, invocation.args] as const;
      })(), { cwd: session.cwd, timeoutMs: 12_000 });
      checks.push({
        status: ps.code === 0 ? 'pass' : 'fail',
        label: 'PowerShell',
        detail: ps.code === 0 ? `v${ps.output.trim().split(/\r?\n/).pop()}` : 'unavailable',
        fix: 'PowerShell 5.1+ ships with Windows 10/11; repair it if missing.',
      });
    }

    checks.push({
      status: session.memory.hasInstructions() ? 'pass' : 'warn',
      label: 'FABLE.md',
      detail: session.memory.hasInstructions() ? session.memory.fableMdPath : 'not created yet',
      fix: 'Run /init to generate project instructions.',
    });

    checks.push({
      status: 'pass',
      label: 'State directory',
      detail: session.stateDir,
    });

    const icon = (status: 'pass' | 'warn' | 'fail'): string => (status === 'pass' ? '✓' : status === 'warn' ? '!' : '✗');
    const labelWidth = Math.max(...checks.map((check) => check.label.length)) + 2;
    const lines = checks.map((check) => `${icon(check.status)} ${check.label.padEnd(labelWidth)}${check.detail}`);
    const fixes = checks.filter((check) => check.fix && check.status !== 'pass');
    if (fixes.length) {
      lines.push('', 'Suggested fixes:');
      for (const check of fixes) lines.push(`  • ${check.label}: ${check.fix}`);
    }
    const failures = checks.filter((check) => check.status === 'fail').length;
    lines.push('', failures === 0 ? 'Core checks passed.' : `${failures} check(s) failed.`);
    session.emitNotice(`FABLE 5.2 doctor\n\n${lines.join('\n')}`, failures === 0 ? 'info' : 'warn');
  },
};

export const geminiCommand: SlashCommand = {
  name: 'gemini',
  description: 'Switch to a Gemini model (Google).',
  usage: '[model id]',
  category: 'config',
  handler: (ctx) => {
    const { session } = ctx;
    const model = ctx.args.trim() || 'gemini-3-flash-preview';
    if (!process.env.GEMINI_API_KEY && !process.env.GOOGLE_API_KEY) {
      session.emitNotice('GEMINI_API_KEY is not configured. Add it to .env.', 'error');
      return;
    }
    session.setModel(model);
  },
};

function resolveModelArg(arg: string): string | undefined {
  const trimmed = arg.trim();
  if (!trimmed) return undefined;
  const asNumber = Number(trimmed);
  if (Number.isInteger(asNumber) && asNumber >= 1 && asNumber <= KNOWN_MODELS.length) {
    return KNOWN_MODELS[asNumber - 1]!.id;
  }
  return trimmed;
}

export const modelsCommand: SlashCommand = {
  name: 'models',
  aliases: ['model-list'],
  description: 'List available models and switch by number or id.',
  usage: '[number | id]',
  category: 'config',
  handler: (ctx) => {
    const { session } = ctx;
    const arg = ctx.args.trim();
    if (!arg) {
      session.requestModelPicker();
    } else {
      const resolved = resolveModelArg(arg);
      if (!resolved) {
        session.emitNotice('Usage: /models [number | id]', 'warn');
        return;
      }
      session.setModel(resolved);
      return;
    }
    const lines: string[] = ['Available models', ''];
    KNOWN_MODELS.forEach((model, index) => {
      const marker = model.id === session.config.model ? '*' : ' ';
      lines.push(`${marker} ${String(index + 1).padStart(2)}. ${model.id.padEnd(34)} ${model.label} — ${model.note}`);
    });
    lines.push('', 'Switch with /models <number> or /models <id>.', 'Groq models need GROQ_API_KEY; Gemini models need GEMINI_API_KEY.');
    session.emitNotice(lines.join('\n'), 'info');
  },
};

export const aboutCommand: SlashCommand = {
  name: 'about',
  description: 'Show application and backend information.',
  category: 'config',
  handler: (ctx) => {
    const { session } = ctx;
    const profile = session.profile;
    const lines = [
      'FABLE 5.2',
      '',
      'An autonomous AI coding agent for the terminal.',
      '',
      `Profile: ${profile.displayName} (${profile.family})`,
      `Provider: ${session.provider?.name ?? 'not configured'}`,
      `Backend model: ${session.config.model}`,
      `Engine: Groq GPT-OSS 120B (OpenAI-compatible)`,
      '',
      'Model profiles (Haiku / Sonnet / Opus) are custom FABLE profiles.',
      'They all route to the same Groq GPT-OSS 120B backend.',
      'FABLE is not an official Anthropic product.',
      '',
      `Working directory: ${session.cwd}`,
      `State directory: ${session.stateDir}`,
    ];
    session.emitNotice(lines.join('\\n'), 'info');
  },
};

export const systemCommands = [
  clearCommand,
  compactCommand,
  costCommand,
  statusCommand,
  exitCommand,
  modelCommand,
  geminiCommand,
  modelsCommand,
  configCommand,
  permissionsCommand,
  addDirCommand,
  doctorCommand,
  aboutCommand,
];
