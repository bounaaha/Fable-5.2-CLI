import type { SlashCommand } from './types.js';

const GROUP_LABELS: Record<string, string> = {
  session: 'Session',
  project: 'Project',
  agent: 'Agents',
  config: 'Configuration',
};

function formatCommand(command: SlashCommand): string {
  const left = `/${command.name}${command.usage ? ` ${command.usage}` : ''}`;
  return `  ${left.padEnd(30)}${command.description}`;
}

export const helpCommand: SlashCommand = {
  name: 'help',
  aliases: ['h', '?'],
  description: 'Show all commands and keyboard shortcuts.',
  usage: '[command]',
  category: 'session',
  handler: (ctx) => {
    const { session, registry } = ctx;
    if (ctx.args) {
      const name = ctx.argv[0]?.replace(/^\//, '') ?? '';
      const command = registry.find(name);
      if (!command) {
        session.emitNotice(`No command named /${name}. Type /help for the full list.`, 'error');
        return;
      }
      const lines = [
        `/${command.name}${command.usage ? ` ${command.usage}` : ''}`,
        command.description,
        command.aliases?.length ? `Aliases: ${command.aliases.map((a) => `/${a}`).join(', ')}` : '',
      ].filter(Boolean);
      session.emitNotice(lines.join('\n'), 'info');
      return;
    }

    const commands = registry.list();
    const lines: string[] = ['FABLE 5.2 — commands', ''];
    for (const category of ['session', 'project', 'agent', 'config'] as const) {
      const group = commands.filter((command) => command.category === category);
      if (group.length === 0) continue;
      lines.push(GROUP_LABELS[category] ?? category);
      for (const command of group) lines.push(formatCommand(command));
      lines.push('');
    }
    lines.push('Keyboard');
    lines.push('  Enter  send              ↑ / ↓  prompt history');
    lines.push('  Ctrl+C stop a turn (twice to exit)   Esc  cancel');
    lines.push('  Ctrl+L clear screen      Ctrl+D  exit');
    lines.push('');
    lines.push('Anything not starting with / is sent to FABLE as a task.');
    session.emitNotice(lines.join('\n'), 'info');
  },
};
