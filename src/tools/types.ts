import type { z } from 'zod';
import type { Risk } from '../security/permissions.js';
import type { PathGuard } from '../security/paths.js';
import type { PermissionBroker } from '../security/permissions.js';
import type { FableConfig } from '../config/schema.js';
import type { ProjectMemoryStore } from '../memory/project.js';
import type { DiffLine } from '../utils/diff.js';

export interface PlanStep {
  step: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export interface ToolMeta {
  filesChanged?: string[];
  additions?: number;
  deletions?: number;
  diff?: DiffLine[];
  exitCode?: number;
  durationMs?: number;
  lines?: number;
  truncated?: boolean;
  plan?: PlanStep[];
  count?: number;
}

export interface ToolResult {
  ok: boolean;
  output: string;
  meta?: ToolMeta;
}

export interface ToolContext {
  cwd: string;
  guard: PathGuard;
  permissions: PermissionBroker;
  config: FableConfig;
  memory: ProjectMemoryStore;
  signal: AbortSignal;
  /** Provided by the session; lets subagents run focused work. */
  delegate?: (agent: string, task: string, signal: AbortSignal) => Promise<string>;
  /** Session callback for /plan progress. */
  updatePlan?: (steps: PlanStep[]) => void;
}

export interface ToolAssessment {
  risk?: Risk;
  alwaysAsk?: boolean;
  action?: string;
  detail?: string;
  rememberKey?: string;
}

export interface ToolDefinition<S = any> {
  name: string;
  description: string;
  schema: z.ZodType<S>;
  risk: Risk;
  /** Short label for UI + permission prompt, e.g. `Read src/app.tsx`. */
  action: (args: S) => string;
  /** Extra detail rendered in the approval prompt. */
  detail?: (args: S) => string | undefined;
  /** Dynamic risk escalation (secrets, dangerous paths, installs). */
  assess?: (args: S, ctx: ToolContext) => Promise<ToolAssessment>;
  /** Allowed without an approval prompt even in ask mode (internal state only). */
  internal?: boolean;
  maxOutputChars?: number;
  execute: (args: S, ctx: ToolContext) => Promise<ToolResult>;
}

export type AnyTool = ToolDefinition<any>;

export interface ToolRunResult {
  tool: string;
  ok: boolean;
  output: string;
  meta?: ToolMeta;
  durationMs: number;
  denied?: boolean;
  error?: string;
}

export function defineTool<S>(definition: ToolDefinition<S>): AnyTool {
  return definition as unknown as AnyTool;
}

export function summarizeArgs(args: unknown): string {
  if (args === null || typeof args !== 'object') return '';
  const record = args as Record<string, unknown>;
  if (typeof record.path === 'string') return record.path;
  if (typeof record.pattern === 'string') return String(record.pattern);
  if (typeof record.command === 'string') return String(record.command);
  if (typeof record.task === 'string') return String(record.task);
  return '';
}
