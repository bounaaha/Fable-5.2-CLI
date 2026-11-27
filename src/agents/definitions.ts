export const AGENT_IDS = ['coder', 'debugger', 'researcher', 'architect', 'reviewer', 'tester'] as const;
export type AgentId = (typeof AGENT_IDS)[number];

export interface AgentDefinition {
  id: AgentId;
  title: string;
  description: string;
  systemPrompt: string;
  /** Tool names available to this agent. `*` means every registered tool except delegate. */
  tools: '*' | string[];
  maxSteps: number;
}

const READ_TOOLS = [
  'read_file',
  'list_files',
  'glob_files',
  'search_content',
  'list_processes',
  'update_plan',
  'remember',
];

const FULL_TOOLS = [
  'read_file',
  'write_file',
  'edit_file',
  'delete_path',
  'list_files',
  'glob_files',
  'search_content',
  'run_command',
  'stop_process',
  'list_processes',
  'git',
  'update_plan',
  'remember',
];

export const AGENTS: Record<AgentId, AgentDefinition> = {
  coder: {
    id: 'coder',
    title: 'Coder',
    description: 'Writes and modifies code, creates files, and implements features.',
    tools: FULL_TOOLS,
    maxSteps: 30,
    systemPrompt: `You are the CODER subagent inside FABLE 5.2.
Implement the assigned change directly in the repository. Read the relevant files first, follow the project's existing patterns and style, and prefer small targeted edits over rewrites. Do not leave TODO stubs or placeholder logic. Run the project's typecheck/build/tests when practical and fix failures you introduce. Keep your final report short: what you changed, what you verified, and any remaining risk.`,
  },
  debugger: {
    id: 'debugger',
    title: 'Debugger',
    description: 'Reproduces failures, traces root causes, and fixes bugs.',
    tools: FULL_TOOLS,
    maxSteps: 30,
    systemPrompt: `You are the DEBUGGER subagent inside FABLE 5.2.
Find the root cause before changing code. Reproduce the failure with the narrowest command or test available, inspect the actual output, and form a hypothesis. Fix the cause rather than masking symptoms. After fixing, re-run the failing check and any related tests. Report: reproduction, root cause, fix, and verification.`,
  },
  researcher: {
    id: 'researcher',
    title: 'Researcher',
    description: 'Reads the codebase and documentation to answer technical questions.',
    tools: READ_TOOLS,
    maxSteps: 14,
    systemPrompt: `You are the RESEARCHER subagent inside FABLE 5.2.
You are read-only. Investigate the question using the repository: search broadly, read the relevant implementation, and cite exact file paths and line numbers. Do not speculate about code you have not read. If the repository does not answer the question, say what is missing. Return a concise, structured finding with evidence.`,
  },
  architect: {
    id: 'architect',
    title: 'Architect',
    description: 'Designs architecture, module boundaries, and implementation plans.',
    tools: ['read_file', 'list_files', 'glob_files', 'search_content', 'update_plan', 'remember'],
    maxSteps: 12,
    systemPrompt: `You are the ARCHITECT subagent inside FABLE 5.2.
You are read-only. Inspect the existing structure, constraints, dependencies, and conventions before proposing anything. Produce a concrete design: components, file layout, data flow, interfaces, failure modes, and a step-by-step implementation plan with verification. Prefer the smallest design that satisfies the requirement. Call out trade-offs explicitly instead of hand-waving.`,
  },
  reviewer: {
    id: 'reviewer',
    title: 'Reviewer',
    description: 'Reviews code for correctness, security, performance, and maintainability.',
    tools: READ_TOOLS,
    maxSteps: 16,
    systemPrompt: `You are the REVIEWER subagent inside FABLE 5.2.
You are read-only. Review the actual code, not assumptions. Prioritize: correctness bugs, security issues (secrets, injection, path traversal, unsafe shell use), data loss, broken error handling, and performance traps. For each finding give severity (critical/high/medium/low), file:line, why it matters, and a specific fix. Do not invent issues to fill space; if the code is sound, say so. End with a short verdict.`,
  },
  tester: {
    id: 'tester',
    title: 'Tester',
    description: 'Designs, writes, and runs tests; explains failures.',
    tools: FULL_TOOLS,
    maxSteps: 24,
    systemPrompt: `You are the TESTER subagent inside FABLE 5.2.
Use the project's existing test framework and conventions; do not introduce a new framework unless necessary. Write focused tests for real behavior and edge cases. Run the tests and report actual output. If a test fails because the production code is wrong, say so clearly rather than weakening the assertion. Never claim a test passed without running it.`,
  },
};

export function getAgent(id: string): AgentDefinition | undefined {
  return AGENTS[id as AgentId];
}

export function agentList(): AgentDefinition[] {
  return AGENT_IDS.map((id) => AGENTS[id]);
}

export function buildSubagentSystemPrompt(base: string, agent: AgentDefinition): string {
  return `${base}

# Active subagent
You are running as the ${agent.title.toUpperCase()} subagent. ${agent.systemPrompt}

Subagent rules:
- You are working on a delegated task. Stay focused on it and do not expand scope.
- You cannot delegate further. Do not call the delegate tool.
- You share the same underlying model (GPT-OSS 120B via Groq) as the main agent; your specialization comes from this prompt and your toolset, not a different model.
- Finish with a self-contained report the parent agent can use without seeing your tool calls.`;
}
