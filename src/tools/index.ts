import { ToolRegistry } from './registry.js';
import { fileTools } from './fs.js';
import { shellTools } from './shell.js';
import { gitTool } from './git.js';
import { sessionTools, delegateTool } from './session.js';
import type { AgentDefinition } from '../agents/definitions.js';

export function createToolRegistry(options: { includeDelegate?: boolean } = {}): ToolRegistry {
  const registry = new ToolRegistry();
  registry.registerAll(fileTools);
  registry.registerAll(shellTools);
  registry.register(gitTool);
  registry.registerAll(sessionTools);
  if (options.includeDelegate !== false) registry.register(delegateTool);
  return registry;
}

/** Registry filtered to the tools an agent is allowed to use. */
export function registryForAgent(base: ToolRegistry, agent: AgentDefinition): ToolRegistry {
  if (agent.tools === '*') {
    const filtered = new ToolRegistry();
    for (const tool of base.list()) {
      if (tool.name === 'delegate') continue;
      filtered.register(tool);
    }
    return filtered;
  }
  const filtered = new ToolRegistry();
  for (const name of agent.tools) {
    const tool = base.get(name);
    if (tool) filtered.register(tool);
  }
  return filtered;
}

/** Registry without the delegate tool (used inside subagents). */
export function registryWithoutDelegate(base: ToolRegistry): ToolRegistry {
  const filtered = new ToolRegistry();
  for (const tool of base.list()) {
    if (tool.name !== 'delegate') filtered.register(tool);
  }
  return filtered;
}
