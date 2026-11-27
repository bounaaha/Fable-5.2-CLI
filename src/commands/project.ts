import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { SlashCommand } from './types.js';
import { buildPlanPrompt } from '../core/prompt.js';
import { inspectProject, projectSnapshot } from '../utils/project.js';
import { isGitRepo, runGit } from '../tools/git.js';
import { formatDuration, oneLine, truncate } from '../utils/text.js';
import { openInEditor } from '../utils/editor.js';

const INIT_SYSTEM = `You write FABLE.md, the instruction file an AI coding agent reads at the start of every session in this repository.

Write a concise, factual markdown file with these sections:
# <Project name>
One paragraph on what the project is.
## Stack
Languages, frameworks, package manager, runtime versions (only if known).
## Commands
Install, dev, build, test, lint — copy exact commands from the provided metadata. If a command is not known, write "Unknown".
## Structure
A short annotated tree of the important directories and entry points (skip generated folders).
## Conventions
Naming, formatting, testing and error-handling patterns actually visible in the project.
## Guardrails
Things an agent must not break, secrets/config rules, and how to verify changes.

Rules:
- Output ONLY the markdown file, no code fences around it, no preamble.
- Never invent scripts, versions, or technologies that are not in the provided facts.
- Keep it under 120 lines and specific to this repository.`;

export const initCommand: SlashCommand = {
  name: 'init',
  description: 'Analyze the project and create a FABLE.md instruction file.',
  category: 'project',
  handler: async (ctx) => {
    const { session } = ctx;
    session.emitNotice('Analyzing project structure, stack, and commands…', 'info');
    const info = await inspectProject(session.cwd);
    const structure = await session.memory.structureSummary(160);
    const snapshot = await projectSnapshot(session.cwd, 9000);
    let existing = '';
    try {
      existing = (await fs.readFile(session.memory.fableMdPath, 'utf8')).slice(0, 4000);
    } catch {
      existing = '';
    }

    const detected = [
      info.testCommand ? `test: ${info.testCommand.command}` : 'test: unknown',
      info.buildCommand ? `build: ${info.buildCommand.command}` : 'build: unknown',
      info.lintCommand ? `lint: ${info.lintCommand.command}` : 'lint: unknown',
      `package manager: ${info.packageManager}`,
    ].join('\n');

    const content = await session.generateText({
      system: INIT_SYSTEM,
      prompt: [
        `Working directory: ${session.cwd}`,
        `Stack: ${session.stack}`,
        `Detected commands:\n${detected}`,
        `Structure:\n${structure}`,
        `Project metadata:\n${snapshot}`,
        existing ? `Existing FABLE.md (improve it, keep anything accurate):\n${existing}` : 'Existing FABLE.md: none',
        '',
        'Write FABLE.md now.',
      ].join('\n\n'),
      maxTokens: 3200,
    });

    const cleaned = stripFence(content).trim();
    if (!cleaned) {
      session.emitNotice('The model returned an empty FABLE.md; nothing was written.', 'error');
      return;
    }
    if (!cleaned.startsWith('#')) {
      session.emitNotice('Model output did not look like markdown; writing it anyway for review.', 'warn');
    }

    const result = await session.runTool('write_file', {
      path: 'FABLE.md',
      content: `${cleaned}\n`,
    });
    if (result.ok) {
      await session.memory.reload();
      await session.refreshStack();
      session.emitNotice('Created FABLE.md. It is loaded into every future turn and is safe to edit by hand.', 'success');
    } else if (!result.denied) {
      session.emitNotice(`Could not write FABLE.md: ${result.output}`, 'error');
    }
  },
};

export const planCommand: SlashCommand = {
  name: 'plan',
  description: 'Create an implementation plan for a task.',
  usage: '<task>',
  category: 'project',
  handler: async (ctx) => {
    const { session } = ctx;
    const task = ctx.args || session.lastUserMessage() || '';
    if (!task.trim()) {
      session.emitNotice('Usage: /plan <task> — or send a task first, then run /plan.', 'warn');
      return;
    }
    session.emitNotice('Inspecting the project and drafting a plan…', 'info');
    const info = await inspectProject(session.cwd);
    const structure = await session.memory.structureSummary(100);
    const git = (await isGitRepo(session.cwd))
      ? (await runGit(['status', '--short'], session.cwd, { signal: undefined })).output
      : 'not a git repository';

    const plan = await session.generateText({
      system: buildPlanPrompt(),
      prompt: [
        `Task: ${task}`,
        `Repository: ${session.cwd}`,
        `Stack: ${session.stack}`,
        info.testCommand ? `Tests: ${info.testCommand.command}` : 'Tests: unknown',
        info.buildCommand ? `Build: ${info.buildCommand.command}` : 'Build: unknown',
        `Structure:\n${structure}`,
        `Git state:\n${git || '(clean)'}`,
      ].join('\n\n'),
      maxTokens: 2400,
    });

    const text = stripFence(plan).trim();
    if (!text) {
      session.emitNotice('The model returned an empty plan.', 'error');
      return;
    }

    const plansDir = await session.memory.plansDir();
    const file = path.join(plansDir, `plan-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
    await fs.writeFile(file, `# Plan: ${oneLine(task, 100)}\n\n${text}\n`, 'utf8');

    const steps = parsePlanSteps(text);
    if (steps.length) {
      session.setPlan(steps);
    }
    session.emitNotice(`Plan\n\n${truncate(text, 4000)}\n\nSaved to ${file}`, 'info');
  },
};

export const reviewCommand: SlashCommand = {
  name: 'review',
  description: 'Review project code for bugs, security, and performance.',
  usage: '[focus]',
  category: 'project',
  handler: async (ctx) => {
    const { session } = ctx;
    session.emitNotice('Collecting repository changes for review…', 'info');
    const git = await isGitRepo(session.cwd);
    const parts: string[] = [`Repository: ${session.cwd}`, `Stack: ${session.stack}`];
    if (git) {
      const [status, stat, diff, staged, untracked] = await Promise.all([
        runGit(['status', '--short', '--branch'], session.cwd),
        runGit(['diff', '--stat'], session.cwd),
        runGit(['diff'], session.cwd),
        runGit(['diff', '--staged'], session.cwd),
        runGit(['ls-files', '--others', '--exclude-standard'], session.cwd),
      ]);
      parts.push(`git status:\n${status.output}`);
      if (stat.output.trim()) parts.push(`Unstaged stat:\n${stat.output}`);
      if (diff.output.trim()) parts.push(`Unstaged diff:\n${truncate(diff.output, 18_000)}`);
      if (staged.output.trim()) parts.push(`Staged diff:\n${truncate(staged.output, 10_000)}`);
      if (untracked.output.trim()) parts.push(`Untracked files:\n${truncate(untracked.output, 3000)}`);
    } else {
      parts.push(`Not a git repository. Project tree:\n${await session.memory.structureSummary(100)}`);
    }
    if (ctx.args) parts.push(`Reviewer focus: ${ctx.args}`);

    const task = `${parts.join('\n\n')}

Perform a read-only code review. Inspect the files that matter; do not rely only on the diff if the repository is small. Prioritize correctness bugs, security issues (secrets, injection, path traversal, unsafe shell use), data loss, error handling, and performance traps. For each finding: severity, file:line, why it matters, and the specific fix. If there are no real issues, say so plainly.`;
    await session.runAgentTask('reviewer', truncate(task, 30_000));
  },
};

export const testCommand: SlashCommand = {
  name: 'test',
  description: 'Detect, run, and analyze the project test suite.',
  usage: '[extra args]',
  category: 'project',
  handler: async (ctx) => {
    const { session } = ctx;
    const info = await inspectProject(session.cwd);
    if (!info.testCommand) {
      session.emitNotice(
        'No test command detected. Supported: package.json test scripts, vitest, jest, pytest, cargo, go, and maven.',
        'warn',
      );
      return;
    }
    if (info.testCommand.command.startsWith('npx') || info.testCommand.command.includes('npm install')) {
      // Local binaries only; npx --no-install never downloads.
    }
    const command = `${info.testCommand.command}${ctx.args ? ` ${ctx.args}` : ''}`;
    session.emitNotice(`Running ${info.testCommand.runner} tests…`, 'info');
    const result = await session.runTool('run_command', {
      command,
      timeout_ms: session.config.commandTimeoutMs,
    });

    if (result.ok) {
      const duration = result.meta?.durationMs;
      session.emitNotice(`Tests passed${duration ? ` in ${formatDuration(duration)}` : ''}.`, 'success');
      return;
    }

    session.emitNotice(
      `Tests failed (exit ${result.meta?.exitCode ?? 'unknown'}).\n\n${truncate(result.output, 3500)}`,
      'error',
    );

    if (session.provider) {
      try {
        session.emitNotice('Analyzing failures…', 'info');
        const diagnosis = await session.generateText({
          system:
            'You diagnose failing test suites. Be concrete and concise. Do not claim you changed or ran anything. Reference exact files, symbols, and commands when they appear in the output.',
          prompt: `Test command: ${command}\n\nOutput:\n${truncate(result.output, 12_000)}\n\nExplain the failure(s) and give the smallest set of fixes. If the output is inconclusive, say exactly what to run next.`,
          maxTokens: 1400,
        });
        if (diagnosis) session.emitNotice(`Failure analysis\n\n${truncate(diagnosis, 3500)}`, 'info');
      } catch (error) {
        session.emitNotice(
          `Could not analyze failures: ${error instanceof Error ? error.message : String(error)}`,
          'warn',
        );
      }
    }
  },
};

export const commitCommand: SlashCommand = {
  name: 'commit',
  description: 'Prepare a Git commit and ask for approval before creating it.',
  usage: '[message]',
  category: 'project',
  handler: async (ctx) => {
    const { session } = ctx;
    if (!(await isGitRepo(session.cwd))) {
      session.emitNotice('This directory is not a git repository. Run git init first.', 'error');
      return;
    }
    const status = await runGit(['status', '--short'], session.cwd);
    if (!status.output.trim() || status.output.trim() === '(no output)') {
      session.emitNotice('Working tree is clean — nothing to commit.', 'info');
      return;
    }

    const [stat, unstaged, staged, untracked] = await Promise.all([
      runGit(['diff', '--stat'], session.cwd),
      runGit(['diff'], session.cwd),
      runGit(['diff', '--staged'], session.cwd),
      runGit(['ls-files', '--others', '--exclude-standard'], session.cwd),
    ]);

    let message = ctx.args.trim();
    if (!message && session.provider) {
      try {
        message = await session.generateText({
          system:
            'You write git commit messages. Output exactly one conventional commit subject line, at most 72 characters, with no quotes, backticks, or explanation.',
          prompt: `Status:\n${status.output}\n\nStat:\n${stat.output}\n\nDiff:\n${truncate(unstaged.output, 8000)}\n\nStaged diff:\n${truncate(staged.output, 3000)}\n\nUntracked:\n${truncate(untracked.output, 1500)}\n\nWrite the commit subject.`,
          maxTokens: 120,
        });
      } catch {
        message = '';
      }
    }
    message = sanitizeCommitMessage(message);
    if (!message) {
      const count = status.output.split(/\r?\n/).filter(Boolean).length;
      message = `chore: update ${count} file${count === 1 ? '' : 's'}`;
    }

    const fileCount = status.output.split(/\r?\n/).filter(Boolean).length;
    const allowed = await session.requestPermission({
      id: `commit_${Date.now()}`,
      tool: 'git',
      risk: 'write',
      alwaysAsk: true,
      action: `Create commit: ${message}`,
      detail: `Stages all changes (git add -A) · ${fileCount} file(s)\n\n${status.output.slice(0, 1500)}`,
      reasons: ['Creating a commit changes repository history'],
    });
    if (!allowed) {
      session.emitNotice('Commit cancelled.', 'warn');
      return;
    }

    const add = await runGit(['add', '-A'], session.cwd);
    if (!add.ok) {
      session.emitNotice(`git add failed:\n${add.output}`, 'error');
      return;
    }
    const commit = await runGit(['commit', '-m', message], session.cwd);
    if (commit.ok) {
      session.emitNotice(`Committed: ${message}\n\n${truncate(commit.output, 1200)}`, 'success');
    } else {
      session.emitNotice(`Commit failed:\n${truncate(commit.output, 2000)}`, 'error');
    }
  },
};

export const memoryCommand: SlashCommand = {
  name: 'memory',
  description: 'Manage project memory (FABLE.md and saved facts).',
  usage: '[add [fact|decision|issue] <text> | forget <n> | edit | reload | path]',
  category: 'project',
  handler: async (ctx) => {
    const { session } = ctx;
    const sub = (ctx.argv[0] ?? 'show').toLowerCase();

    if (sub === 'show' || sub === 'list') {
      const entries = session.memory.all();
      const lines = [
        `FABLE.md: ${session.memory.hasInstructions() ? session.memory.fableMdPath : '(not created — run /init)'}`,
        `Memory file: ${session.memory.memoryFile}`,
        '',
        entries.length ? 'Saved entries:' : 'No saved entries yet.',
      ];
      entries.forEach((entry, index) => {
        lines.push(`  ${String(index + 1).padStart(2)}. [${entry.kind}] ${entry.text}`);
      });
      lines.push('', 'Add: /memory add decision "Use Zod for config validation"', 'Remove: /memory forget <n>');
      session.emitNotice(lines.join('\n'), 'info');
      return;
    }

    if (sub === 'path') {
      session.emitNotice(
        `FABLE.md: ${session.memory.fableMdPath}\nMemory:  ${session.memory.memoryFile}\nPlans:   ${path.join(session.projectStateDir, 'plans')}`,
        'info',
      );
      return;
    }

    if (sub === 'add') {
      const kinds = ['fact', 'facts', 'decision', 'decisions', 'issue', 'issues'];
      const first = (ctx.argv[1] ?? '').toLowerCase();
      const explicit = kinds.includes(first);
      const kind = !explicit
        ? 'facts'
        : first.startsWith('decision')
          ? 'decisions'
          : first.startsWith('issue')
            ? 'issues'
            : 'facts';
      const text = (explicit ? ctx.argv.slice(2).join(' ') : ctx.argv.slice(1).join(' ')).trim();
      if (text.length < 3) {
        session.emitNotice('Usage: /memory add [fact|decision|issue] <text>', 'warn');
        return;
      }
      await session.memory.add(kind, text, 'user');
      session.emitNotice(`Saved to ${kind}: ${text}`, 'success');
      return;
    }

    if (sub === 'forget') {
      const index = Number(ctx.argv[1]);
      if (!Number.isInteger(index) || index < 1) {
        session.emitNotice('Usage: /memory forget <n> (see /memory for numbering)', 'warn');
        return;
      }
      const removed = await session.memory.remove(index - 1);
      if (!removed) session.emitNotice(`No memory entry ${index}.`, 'error');
      else session.emitNotice(`Removed [${removed.kind}] ${removed.text}`, 'success');
      return;
    }

    if (sub === 'edit') {
      try {
        await fs.access(session.memory.fableMdPath);
      } catch {
        await fs.writeFile(
          session.memory.fableMdPath,
          '# Project instructions\n\nAdd rules and context for FABLE here.\n',
          'utf8',
        );
      }
      const message = await openInEditor(session.memory.fableMdPath);
      session.emitNotice(message, 'info');
      return;
    }

    if (sub === 'reload') {
      await session.memory.reload();
      await session.refreshStack();
      session.emitNotice('Reloaded FABLE.md and project memory.', 'success');
      return;
    }

    session.emitNotice(
      'Usage: /memory [show | add [fact|decision|issue] <text> | forget <n> | edit | reload | path]',
      'warn',
    );
  },
};

export const projectCommands = [initCommand, planCommand, reviewCommand, testCommand, commitCommand, memoryCommand];

function stripFence(text: string): string {
  const trimmed = text.trim();
  const match = /^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed);
  return match ? match[1]!.trim() : trimmed;
}

function sanitizeCommitMessage(message: string): string {
  const first = message
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !/^commit message:?$/i.test(line));
  if (!first) return '';
  return first
    .replace(/^commit message:\s*/i, '')
    .replace(/^["'`]+|["'`]+$/g, '')
    .trim()
    .slice(0, 100);
}

function parsePlanSteps(plan: string): Array<{ step: string; status: 'pending' | 'in_progress' | 'completed' }> {
  const lines = plan.split(/\r?\n/);
  const start = lines.findIndex((line) => /^##\s+steps/i.test(line));
  if (start === -1) return [];
  const steps: string[] = [];
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index]!;
    if (/^##\s+/.test(line)) break;
    const match = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    if (match) steps.push(match[1]!.trim());
  }
  return steps.slice(0, 20).map((step, index) => ({
    step,
    status: index === 0 ? 'in_progress' : 'pending',
  }));
}
