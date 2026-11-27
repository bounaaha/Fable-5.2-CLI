import { CommandRegistry } from './registry.js';
import { helpCommand } from './help.js';
import { systemCommands } from './system.js';
import { projectCommands } from './project.js';
import { agentsCommand } from './agents.js';

export function createCommandRegistry(): CommandRegistry {
  return new CommandRegistry().registerAll([
    helpCommand,
    ...systemCommands,
    ...projectCommands,
    agentsCommand,
  ]);
}

export type { SlashCommand, CommandContext, CommandUI } from './types.js';
export { CommandRegistry, tokenize } from './registry.js';
export { helpCommand } from './help.js';
