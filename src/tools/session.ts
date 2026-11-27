import { z } from 'zod';
import { defineTool } from './types.js';
import { AGENT_IDS } from '../agents/definitions.js';

export const updatePlanTool = defineTool({
  name: 'update_plan',
  description:
    'Publish or update the task plan shown in the UI. Use for multi-step work and keep statuses accurate.',
  risk: 'read',
  internal: true,
  schema: z.object({
    steps: z
      .array(
        z.object({
          step: z.string().min(1).max(300),
          status: z.enum(['pending', 'in_progress', 'completed']),
        }),
      )
      .min(1)
      .max(30),
  }),
  action: (args) => `Plan · ${args.steps.length} steps`,
  execute: async (args, ctx) => {
    ctx.updatePlan?.(args.steps);
    const lines = args.steps.map((step) => {
      const mark = step.status === 'completed' ? '✓' : step.status === 'in_progress' ? '▸' : '○';
      return `${mark} ${step.step}`;
    });
    return {
      ok: true,
      output: `Plan updated:\n${lines.join('\n')}`,
      meta: { plan: args.steps },
    };
  },
});

export const rememberTool = defineTool({
  name: 'remember',
  description:
    'Save a durable project fact, decision, or known issue to project memory. Use sparingly for information useful in future sessions.',
  risk: 'read',
  internal: true,
  schema: z.object({
    kind: z.enum(['facts', 'decisions', 'issues']).describe('Memory category.'),
    text: z.string().min(3).max(1000).describe('Concise statement to remember.'),
  }),
  action: (args) => `Remember ${args.kind.slice(0, -1)}`,
  execute: async (args, ctx) => {
    await ctx.memory.add(args.kind, args.text, 'agent');
    return { ok: true, output: `Saved to project memory (${args.kind}): ${args.text}` };
  },
});

export const delegateTool = defineTool({
  name: 'delegate',
  description:
    'Delegate a focused task to a specialized subagent (same model, different role and tools). Good for an independent review, deep debugging, research, tests, or architecture. The subagent returns a report; you remain responsible for the final answer.',
  risk: 'read',
  internal: true,
  schema: z.object({
    agent: z.enum(AGENT_IDS).describe('Subagent role.'),
    task: z.string().min(10).max(12_000).describe('Self-contained task, including relevant paths and constraints.'),
  }),
  action: (args) => `Delegate to ${args.agent}`,
  detail: (args) => args.task,
  execute: async (args, ctx) => {
    if (!ctx.delegate) {
      return { ok: false, output: 'Delegation is not available in this context.' };
    }
    const report = await ctx.delegate(args.agent, args.task, ctx.signal);
    return { ok: true, output: report };
  },
});

export const sessionTools = [updatePlanTool, rememberTool];
