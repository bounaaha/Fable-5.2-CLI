import type { SlashCommand } from './types.js';
import { AGENTS, AGENT_IDS, getAgent } from '../agents/definitions.js';

export const agentsCommand: SlashCommand = {
  name: 'agents',
  description: 'List, inspect, or run specialized subagents.',
  usage: '[list | show <id> | run <id> <task> | <id> <task>]',
  category: 'agent',
  handler: async (ctx) => {
    const { session } = ctx;
    const sub = (ctx.argv[0] ?? 'list').toLowerCase();

    if (sub === 'show') {
      const agent = getAgent(ctx.argv[1] ?? '');
      if (!agent) {
        session.emitNotice(`Unknown agent. Available: ${AGENT_IDS.join(', ')}`, 'error');
        return;
      }
      const tools = agent.tools === '*' ? 'all tools except delegate' : agent.tools.join(', ');
      session.emitNotice(
        [
          `${agent.title} (${agent.id})`,
          agent.description,
          '',
          `Model: ${session.config.model} (shared with FABLE — subagents are role-specialized, not separate models)`,
          `Max steps: ${agent.maxSteps}`,
          `Tools: ${tools}`,
          '',
          'Role prompt:',
          agent.systemPrompt,
        ].join('\n'),
        'info',
      );
      return;
    }

    if (sub === 'run' || (getAgent(sub) && ctx.argv.length > 1)) {
      const runIndex = sub === 'run' ? 1 : 0;
      const agentId = (ctx.argv[runIndex] ?? '').toLowerCase();
      const task = ctx.argv.slice(runIndex + 1).join(' ').trim();
      const agent = getAgent(agentId);
      if (!agent) {
        session.emitNotice(`Unknown agent "${agentId}". Available: ${AGENT_IDS.join(', ')}`, 'error');
        return;
      }
      if (!task) {
        session.emitNotice(`Usage: /agents run ${agent.id} <task>`, 'warn');
        return;
      }
      session.emitNotice(`Delegating to ${agent.title}…`, 'info');
      await session.runAgentTask(agent.id, task);
      return;
    }

    const lines: string[] = [
      'Specialized agents',
      '',
      'id           max steps  description',
      '──────────────────────────────────────────────────────────────────────────',
    ];
    for (const id of AGENT_IDS) {
      const agent = AGENTS[id];
      lines.push(`${agent.id.padEnd(13)}${String(agent.maxSteps).padEnd(11)}${agent.description}`);
    }
    lines.push(
      '',
      'All agents run the same model (GPT-OSS 120B via Groq) with different role prompts and tool permissions.',
      'The main agent can delegate automatically, or you can run one explicitly:',
      '  /agents run reviewer Review src/core for error handling gaps',
      '  /agents show tester',
    );
    session.emitNotice(lines.join('\n'), 'info');
  },
};
