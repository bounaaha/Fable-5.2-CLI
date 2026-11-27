import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';

import type { FableConfig, PermissionMode } from '../config/schema.js';
import { MODEL_CONTEXT_WINDOWS } from '../config/schema.js';
import type { ChatMessage, Provider, ToolCall, Usage } from '../providers/types.js';
import { EMPTY_USAGE } from '../providers/types.js';
import { GroqProvider } from '../providers/groq.js';
import { PathGuard } from '../security/paths.js';
import { PermissionBroker, type PermissionHandler, type PermissionRequest } from '../security/permissions.js';
import { ProjectMemoryStore } from '../memory/project.js';
import { ToolRegistry } from '../tools/registry.js';
import { createToolRegistry, registryForAgent } from '../tools/index.js';
import type { PlanStep, ToolContext, ToolRunResult } from '../tools/types.js';
import { runAgentTurn, type TurnEvents, type ToolEndEvent, type ToolStartEvent } from './agent.js';
import { buildSystemPrompt, type PromptContext } from './prompt.js';
import { buildSubagentSystemPrompt, getAgent, type AgentId } from '../agents/definitions.js';
import { UsageTracker } from './cost.js';
import { fitMessages, messagesTokens } from './context.js';
import { summarizeConversation } from './compact.js';
import { Emitter } from './emitter.js';
import { debugLog } from '../utils/logger.js';
import { oneLine, estimateTokens, truncate } from '../utils/text.js';
import { stopAllBackground } from '../utils/process.js';
import { DEFAULT_PROFILE_ID, getProfile, listProfiles, type ModelProfile } from '../models/model-registry.js';

export type NoticeLevel = 'info' | 'success' | 'warn' | 'error';
export type SessionStatus = 'idle' | 'thinking' | 'streaming' | 'tool' | 'waiting' | 'error';

export interface SessionEventMap {
  'assistant-start': (info: { label?: string }) => void;
  'text-delta': (delta: string) => void;
  'assistant-end': (info: { text: string; label?: string; aborted?: boolean }) => void;
  'tool-start': (event: ToolStartEvent) => void;
  'tool-end': (event: ToolEndEvent) => void;
  notice: (notice: { text: string; level: NoticeLevel }) => void;
  plan: (steps: PlanStep[]) => void;
  status: (status: SessionStatus, detail?: string) => void;
  'model-picker': (profiles: import('../models/model-profiles.js').ModelProfile[]) => void;
  usage: (tracker: UsageTracker) => void;
}

export interface SessionOptions {
  cwd: string;
  config: FableConfig;
  apiKey?: string;
  stateDir: string;
  projectStateDir: string;
  provider?: Provider;
  guard?: PathGuard;
  registry?: ToolRegistry;
  extraRoots?: string[];
  permissionHandler?: PermissionHandler;
  persist?: boolean;
}

export interface CreateSessionResult {
  session: Session;
  restoredMessages: number;
  warnings: string[];
}

const persistedMessageSchema = z.object({
  role: z.enum(['user', 'assistant', 'tool', 'system']),
  content: z.string().nullable(),
  tool_calls: z
    .array(
      z.object({
        id: z.string(),
        type: z.literal('function'),
        function: z.object({ name: z.string(), arguments: z.string() }),
      }),
    )
    .optional(),
  tool_call_id: z.string().optional(),
  name: z.string().optional(),
});

const sessionFileSchema = z.object({
  version: z.literal(1),
  cwd: z.string(),
  savedAt: z.string(),
  model: z.string(),
  profile: z.string().optional(),
  messages: z.array(persistedMessageSchema).default([]),
  usage: z
    .object({
      calls: z.number(),
      promptTokens: z.number(),
      completionTokens: z.number(),
      cachedTokens: z.number(),
      totalTokens: z.number(),
    })
    .optional(),
  plan: z
    .array(z.object({ step: z.string(), status: z.enum(['pending', 'in_progress', 'completed']) }))
    .optional(),
});

const settingsSchema = z.object({
  extraRoots: z.array(z.string()).default([]),
});

export class Session {
  readonly cwd: string;
  readonly stateDir: string;
  readonly projectStateDir: string;
  readonly config: FableConfig;
  readonly guard: PathGuard;
  readonly broker: PermissionBroker;
  readonly registry: ToolRegistry;
  readonly memory: ProjectMemoryStore;
  readonly usage = new UsageTracker();
  readonly events = new Emitter<SessionEventMap>();
  readonly sessionFile: string;
  readonly settingsFile: string;

  private readonly apiKey?: string;
  private readonly geminiApiKey?: string;
  private readonly persist: boolean;
  private providerInstance: Provider | undefined;
  private injectedProvider: Provider | undefined;
  private conversation: ChatMessage[] = [];
  private planSteps: PlanStep[] = [];
  private profileId: string = DEFAULT_PROFILE_ID;
  private abortController: AbortController | null = null;
  private busy = false;
  private statusValue: SessionStatus = 'idle';
  private statusDetail: string | undefined;
  private stackInfo = '';
  private settingsExtraRoots: string[] = [];

  constructor(options: SessionOptions) {
    this.cwd = path.resolve(options.cwd);
    this.stateDir = options.stateDir;
    this.projectStateDir = options.projectStateDir;
    this.config = options.config;
    this.apiKey = options.apiKey;
    this.geminiApiKey = process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim();
    this.persist = options.persist ?? true;
    this.injectedProvider = options.provider;
    this.providerInstance =
      options.provider ??
      this.createProvider(options.config.model);

    this.memory = new ProjectMemoryStore(this.cwd);
    const protectedDirs = dedupe([options.stateDir, options.projectStateDir]);
    this.guard =
      options.guard ??
      new PathGuard({
        cwd: this.cwd,
        extraRoots: options.extraRoots ?? [],
        protectedDirs,
      });
    this.broker = new PermissionBroker({
      mode: options.config.permissions,
      ...(options.permissionHandler ? { handler: options.permissionHandler } : {}),
    });
    this.registry = options.registry ?? createToolRegistry();

    const hash = createHash('sha1').update(this.cwd.toLowerCase()).digest('hex').slice(0, 16);
    this.sessionFile = path.join(this.stateDir, 'projects', hash, 'session.json');
    this.settingsFile = path.join(this.projectStateDir, 'settings.json');
  }

  get provider(): Provider | undefined {
    return this.providerInstance;
  }

  get isBusy(): boolean {
    return this.busy;
  }

  get status(): SessionStatus {
    return this.statusValue;
  }

  get messages(): readonly ChatMessage[] {
    return this.conversation;
  }

  get plan(): PlanStep[] {
    return [...this.planSteps];
  }

  get extraRoots(): string[] {
    return [...this.settingsExtraRoots];
  }

  get stack(): string {
    return this.stackInfo;
  }

  get profile(): ModelProfile {
    return getProfile(this.profileId) ?? getProfile(DEFAULT_PROFILE_ID)!;
  }

  async initialize(): Promise<{ restoredMessages: number; warnings: string[] }> {
    const warnings: string[] = [];
    await fs.mkdir(this.stateDir, { recursive: true });
    await fs.mkdir(this.projectStateDir, { recursive: true });
    await this.memory.load();
    this.stackInfo = await this.memory.detectStack();
    await this.loadSettings(warnings);

    if (!this.providerInstance) {
      const missing = [];
      if (!this.apiKey) missing.push('GROQ_API_KEY');
      if (!this.geminiApiKey) missing.push('GEMINI_API_KEY');
      warnings.push(
        `No API key configured (${missing.join(', ') || 'unknown'}). Set the key in .env or run \`fable --setup\`.`,
      );
    }

    const restored = await this.loadSession(warnings);
    return { restoredMessages: restored, warnings };
  }

  setPermissionHandler(handler: PermissionHandler | undefined): void {
    this.broker.setHandler(handler);
  }

  setPermissionMode(mode: PermissionMode): void {
    this.config.permissions = mode;
    this.broker.setMode(mode);
    this.emitNotice(`Permission mode set to ${mode}.`, 'success');
  }

  private createProvider(model: string): Provider | undefined {
    const isGemini = model.toLowerCase().startsWith('gemini');
    const apiKey = isGemini ? this.geminiApiKey : this.apiKey;
    if (!apiKey) return undefined;
    const baseUrl = isGemini
      ? 'https://generativelanguage.googleapis.com/v1beta/openai'
      : this.config.baseUrl;
    return new GroqProvider({
      apiKey,
      baseUrl,
      model,
      maxRetries: this.config.maxRetries,
      timeoutMs: this.config.requestTimeoutMs,
      name: isGemini ? 'gemini' : 'groq',
    });
  }

  setModel(model: string): void {
    const trimmed = model.trim();
    if (!trimmed) throw new Error('Model name cannot be empty.');
    this.config.model = trimmed;
    const context = MODEL_CONTEXT_WINDOWS[trimmed];
    if (context) this.config.contextWindow = context;
    if (!this.injectedProvider) {
      const provider = this.createProvider(trimmed);
      if (provider) this.providerInstance = provider;
    }
    this.emitNotice(`Model set to ${trimmed}.`, 'success');
  }

  setProfile(id: string): void {
    const profile = getProfile(id);
    if (!profile) throw new Error(`Unknown model profile "${id}".`);
    this.profileId = profile.id;
    this.config.temperature = profile.temperature;
    this.config.maxTokens = profile.maxTokens;
    this.emitNotice(`Model profile set to ${profile.displayName}.`, 'success');
  }

  requestModelPicker(): void {
    this.events.emit('model-picker', listProfiles());
  }

  setTemperature(value: number): void {
    if (!Number.isFinite(value) || value < 0 || value > 2) {
      throw new Error('Temperature must be between 0 and 2.');
    }
    this.config.temperature = value;
  }

  setMaxTokens(value: number): void {
    if (!Number.isInteger(value) || value < 256 || value > 65_536) {
      throw new Error('maxTokens must be an integer between 256 and 65536.');
    }
    this.config.maxTokens = value;
  }

  async addRoot(dir: string): Promise<string> {
    const resolved = await this.guard.resolveNewRoot(dir);
    if (this.guard.approvedRoots.some((root) => path.resolve(root).toLowerCase() === resolved.toLowerCase())) {
      throw new Error(`${resolved} is already an approved directory.`);
    }
    this.guard.addRoot(resolved);
    this.settingsExtraRoots = dedupe([...this.settingsExtraRoots, resolved]);
    await this.saveSettings();
    return resolved;
  }

  private async loadSettings(warnings: string[]): Promise<void> {
    try {
      const raw = await fs.readFile(this.settingsFile, 'utf8');
      const parsed = settingsSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        warnings.push(`Ignored invalid ${this.settingsFile}.`);
        return;
      }
      for (const root of parsed.data.extraRoots) {
        try {
          const resolved = await fs.realpath(root);
          const stat = await fs.stat(resolved);
          if (stat.isDirectory()) {
            this.guard.addRoot(resolved);
            this.settingsExtraRoots.push(resolved);
          }
        } catch {
          warnings.push(`Saved working directory no longer exists: ${root}`);
        }
      }
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code !== 'ENOENT') warnings.push(`Could not read ${this.settingsFile}: ${err.message}`);
    }
  }

  private async saveSettings(): Promise<void> {
    await fs.mkdir(this.projectStateDir, { recursive: true });
    await fs.writeFile(
      this.settingsFile,
      `${JSON.stringify({ extraRoots: this.settingsExtraRoots }, null, 2)}\n`,
      'utf8',
    );
  }

  // ------------------------------------------------------------------ runs

  async send(input: string): Promise<void> {
    const text = input.trim();
    if (!text) return;
    if (this.busy) {
      this.emitNotice('FABLE is already working. Press Ctrl+C to stop the current turn.', 'warn');
      return;
    }
    if (!this.providerInstance) {
      this.emitNotice(
        'GROQ_API_KEY is not configured. Add it to .env (see .env.example) or run `fable --setup`.',
        'error',
      );
      return;
    }

    this.busy = true;
    this.abortController = new AbortController();
    const signal = this.abortController.signal;
    this.setStatus('thinking');
    this.conversation.push({ role: 'user', content: text });

    try {
      await this.maybeAutoCompact(signal);
      const turnResult = await runAgentTurn({
        provider: this.providerInstance,
        registry: this.registry,
        config: this.config,
        systemPrompt: this.buildPrompt(),
        messages: this.conversation,
        signal,
        events: this.turnEvents(),
        toolContext: this.toolContext(signal),
      });

      this.conversation.push(...turnResult.messages);

      if (turnResult.error) {
        this.emitNotice(turnResult.error, 'error');
        this.setStatus('error');
      } else if (turnResult.aborted) {
        this.emitNotice('Stopped.', 'warn');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.emitNotice(message, 'error');
      this.setStatus('error');
    } finally {
      this.busy = false;
      this.abortController = null;
      this.setStatus('idle');
      await this.saveSession();
    }
  }

  /** Runs a specialized subagent and returns its final report. */
  async runSubagent(agentId: string, task: string, signal: AbortSignal): Promise<string> {
    const agent = getAgent(agentId);
    if (!agent) throw new Error(`Unknown subagent "${agentId}". Available: coder, debugger, researcher, architect, reviewer, tester.`);
    if (!this.providerInstance) throw new Error('No provider configured.');
    if (!this.stackInfo) this.stackInfo = await this.memory.detectStack();

    const registry = registryForAgent(this.registry, agent);
    const systemPrompt = buildSubagentSystemPrompt(this.buildPrompt(), agent);
    const result = await runAgentTurn({
      provider: this.providerInstance,
      registry,
      config: this.config,
      systemPrompt,
      messages: [{ role: 'user', content: task }],
      signal,
      events: this.turnEvents(agent.title),
      toolContext: this.toolContext(signal),
      maxSteps: agent.maxSteps,
      label: agent.title,
    });
    if (result.error) return `Subagent ${agent.title} failed: ${result.error}`;
    const text = result.finalText.trim();
    return text || `The ${agent.title} subagent finished without a written report.`;
  }

  /** Command entry point: runs a subagent as the visible activity. */
  async runAgentTask(agentId: string, task: string): Promise<string | undefined> {
    if (this.busy) {
      this.emitNotice('FABLE is busy; wait for the current turn or press Ctrl+C.', 'warn');
      return undefined;
    }
    if (!this.providerInstance) {
      this.emitNotice('GROQ_API_KEY is not configured.', 'error');
      return undefined;
    }
    this.busy = true;
    this.abortController = new AbortController();
    this.setStatus('thinking', `${agentId} agent`);
    try {
      return await this.runSubagent(agentId, task, this.abortController.signal);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.emitNotice(message, 'error');
      return undefined;
    } finally {
      this.busy = false;
      this.abortController = null;
      this.setStatus('idle');
      await this.saveSession();
    }
  }

  /** One-shot model call with no tools. Used by /init, /plan, /commit. */
  async generateText(options: {
    system?: string;
    prompt: string;
    maxTokens?: number;
    temperature?: number;
    signal?: AbortSignal;
  }): Promise<string> {
    if (!this.providerInstance) throw new Error('GROQ_API_KEY is not configured.');
    const result = await this.providerInstance.stream(
      {
        messages: [
          ...(options.system ? [{ role: 'system' as const, content: options.system }] : []),
          { role: 'user' as const, content: options.prompt },
        ],
        temperature: options.temperature ?? this.config.temperature,
        maxTokens: options.maxTokens ?? Math.min(this.config.maxTokens, 4096),
        ...(options.signal ? { signal: options.signal } : {}),
      },
      {},
    );
    this.accumulateUsage(result.usage);
    return (result.message.content ?? '').trim();
  }

  async runTool(name: string, args: Record<string, unknown>): Promise<ToolRunResult> {
    const tool = this.registry.get(name);
    if (!tool) {
      return { tool: name, ok: false, output: `Unknown tool "${name}".`, durationMs: 0 };
    }
    let description = name;
    let risk = tool.risk;
    let detail: string | undefined;
    try {
      description = tool.action(args);
      detail = tool.detail?.(args);
    } catch {
      // Keep defaults.
    }
    this.events.emit('tool-start', {
      id: `cmd_${Date.now()}`,
      name,
      summary: oneLine(description, 100),
      risk,
      ...(detail ? { detail } : {}),
    });
    const signal = this.abortController?.signal ?? new AbortController().signal;
    const result = await this.registry.run(name, args, this.toolContext(signal));
    this.events.emit('tool-end', {
      id: `cmd_${Date.now()}`,
      name,
      summary: oneLine(description, 100),
      ok: result.ok,
      denied: Boolean(result.denied),
      durationMs: result.durationMs,
      output: truncate(result.output, 2000, '\n…[truncated]'),
      meta: result.meta,
    });
    return result;
  }

  async requestPermission(request: PermissionRequest): Promise<boolean> {
    const outcome = await this.broker.check(request);
    return outcome.allowed;
  }

  abort(): void {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
  }

  // -------------------------------------------------------------- compaction

  async compact(options: { instructions?: string; preserveLastUser?: boolean; silent?: boolean } = {}): Promise<string | undefined> {
    if (!this.providerInstance) {
      this.emitNotice('GROQ_API_KEY is not configured.', 'error');
      return undefined;
    }
    const total = this.conversation.length;
    if (total < 4) {
      if (!options.silent) this.emitNotice('Nothing to compact yet.', 'info');
      return undefined;
    }
    if (this.busy) {
      this.emitNotice('FABLE is busy; stop the current turn before compacting.', 'warn');
      return undefined;
    }

    this.busy = true;
    this.abortController = new AbortController();
    this.setStatus('thinking', 'compacting context');
    try {
      const preserve = options.preserveLastUser && this.conversation[total - 1]?.role === 'user';
      const toSummarize = preserve ? this.conversation.slice(0, -1) : this.conversation;
      const lastUser = preserve ? this.conversation[total - 1] : undefined;
      if (!options.silent) this.emitNotice('Summarizing conversation history…', 'info');
      const result = await summarizeConversation(this.providerInstance, toSummarize, {
        signal: this.abortController.signal,
        ...(options.instructions ? { extraInstructions: options.instructions } : {}),
      });
      this.accumulateUsage(result.usage);
      const summaryMessage: ChatMessage = {
        role: 'user',
        content: `# Earlier conversation summary\n\n${result.summary}`,
      };
      this.conversation = lastUser ? [summaryMessage, lastUser] : [summaryMessage];
      this.emitNotice(`Compacted ${toSummarize.length} messages into a summary.`, 'success');
      await this.saveSession();
      return result.summary;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.emitNotice(`Compaction failed: ${message}`, 'error');
      return undefined;
    } finally {
      this.busy = false;
      this.abortController = null;
      this.setStatus('idle');
    }
  }

  private async maybeAutoCompact(signal: AbortSignal): Promise<void> {
    if (!this.providerInstance || this.conversation.length < 8) return;
    const systemTokens = estimateTokens(this.buildPrompt());
    const used = systemTokens + messagesTokens(this.conversation);
    const budget = this.config.contextWindow - this.config.maxTokens;
    if (used < budget * 0.82) return;
    if (signal.aborted) return;
    this.emitNotice(
      `Context is ${Math.round((used / budget) * 100)}% full — summarizing earlier messages automatically.`,
      'warn',
    );
    try {
      const toSummarize = this.conversation.slice(0, -1);
      const lastUser = this.conversation[this.conversation.length - 1]!;
      const result = await summarizeConversation(this.providerInstance, toSummarize, { signal });
      this.accumulateUsage(result.usage);
      this.conversation = [
        { role: 'user', content: `# Earlier conversation summary\n\n${result.summary}` },
        lastUser,
      ];
      this.emitNotice('Context compacted automatically.', 'success');
      await this.saveSession();
    } catch (error) {
      debugLog('session', 'auto-compact failed', { message: error instanceof Error ? error.message : String(error) });
      this.emitNotice('Auto-compaction failed; older messages will be trimmed for this turn.', 'warn');
    }
  }

  clear(options: { keepUsage?: boolean } = {}): void {
    this.conversation = [];
    this.planSteps = [];
    this.events.emit('plan', []);
    if (options.keepUsage === false) this.usage.reset();
    this.emitNotice('Conversation cleared.', 'success');
    void this.saveSession();
  }

  // ----------------------------------------------------------------- helpers

  contextUsage(): { used: number; budget: number; percent: number } {
    let systemTokens = 0;
    try {
      systemTokens = estimateTokens(this.buildPrompt());
    } catch {
      systemTokens = 4000;
    }
    const used = systemTokens + messagesTokens(this.conversation);
    const budget = Math.max(1, this.config.contextWindow - this.config.maxTokens);
    return { used, budget, percent: Math.min(100, Math.round((used / budget) * 100)) };
  }

  recentActivity(limit = 3): string[] {
    return this.conversation
      .filter((message) => message.role === 'user')
      .slice(-limit)
      .reverse()
      .map((message) => oneLine(message.content ?? '', 90))
      .filter(Boolean);
  }

  messageCount(): number {
    return this.conversation.length;
  }

  lastUserMessage(): string | undefined {
    for (let index = this.conversation.length - 1; index >= 0; index--) {
      const message = this.conversation[index]!;
      if (message.role === 'user' && !message.content?.startsWith('# Earlier conversation summary')) {
        return message.content ?? undefined;
      }
    }
    return undefined;
  }

  setPlan(steps: PlanStep[]): void {
    this.planSteps = steps;
    this.events.emit('plan', steps);
  }

  async refreshStack(): Promise<void> {
    this.stackInfo = await this.memory.detectStack();
  }

  private buildPrompt(): string {
    const ctx: PromptContext = {
      cwd: this.cwd,
      roots: this.guard.approvedRoots,
      config: this.config,
      permissionMode: this.broker.mode,
      projectMemory: this.memory.promptBlock(),
      stack: this.stackInfo || 'unknown',
      instructionsPresent: this.memory.hasInstructions(),
    };
    const base = buildSystemPrompt(ctx);
    return `${base}\n\n<model_profile name="${this.profile.displayName}">\n${this.profile.systemPrompt}\n</model_profile>`;
  }

  private toolContext(signal: AbortSignal): ToolContext {
    return {
      cwd: this.cwd,
      guard: this.guard,
      permissions: this.broker,
      config: this.config,
      memory: this.memory,
      signal,
      delegate: (agent, task, childSignal) => this.runSubagent(agent, task, childSignal),
      updatePlan: (steps) => {
        this.planSteps = steps;
        this.events.emit('plan', steps);
      },
    };
  }

  private turnEvents(label?: string): TurnEvents {
    return {
      onAssistantStart: (activeLabel) => {
        this.setStatus('streaming');
        this.events.emit('assistant-start', { ...(activeLabel ?? label ? { label: activeLabel ?? label } : {}) });
      },
      onTextDelta: (delta) => this.events.emit('text-delta', delta),
      onAssistantEnd: (text, info) =>
        this.events.emit('assistant-end', {
          text,
          ...(label ? { label } : {}),
          ...(info.aborted ? { aborted: true } : {}),
        }),
      onToolStart: (event) => {
        this.setStatus('tool', event.name);
        this.events.emit('tool-start', event);
      },
      onToolEnd: (event) => {
        this.setStatus('thinking');
        this.events.emit('tool-end', event);
      },
      onUsage: (usage) => this.accumulateUsage(usage),
      onNotice: (text, level) => this.emitNotice(text, level ?? 'info'),
      onPlan: (steps) => {
        this.planSteps = steps;
        this.events.emit('plan', steps);
      },
      onError: (message) => this.emitNotice(message, 'error'),
    };
  }

  private accumulateUsage(usage: Usage): void {
    if (usage.totalTokens === 0 && usage.promptTokens === 0 && usage.completionTokens === 0) return;
    this.usage.add(usage, this.config.model);
    this.events.emit('usage', this.usage);
  }

  emitNotice(text: string, level: NoticeLevel = 'info'): void {
    this.events.emit('notice', { text, level });
  }

  setStatus(status: SessionStatus, detail?: string): void {
    this.statusValue = status;
    this.statusDetail = detail;
    this.events.emit('status', status, detail);
  }

  // -------------------------------------------------------------- persistence

  async saveSession(): Promise<void> {
    if (!this.persist) return;
    try {
      const messages = this.conversation.slice(-160).map((message) => ({
        role: message.role,
        content: message.content !== null ? truncate(message.content, 20_000, '\n…[truncated on save]') : null,
        ...(message.tool_calls ? { tool_calls: message.tool_calls } : {}),
        ...(message.tool_call_id ? { tool_call_id: message.tool_call_id } : {}),
        ...(message.name ? { name: message.name } : {}),
      }));
      const payload = {
        version: 1,
        cwd: this.cwd,
        savedAt: new Date().toISOString(),
        model: this.config.model,
        profile: this.profileId,
        messages,
        usage: this.usage.totals,
        plan: this.planSteps,
      };
      await fs.mkdir(path.dirname(this.sessionFile), { recursive: true });
      await fs.writeFile(this.sessionFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    } catch (error) {
      debugLog('session', 'failed to save session', {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async loadSession(warnings: string[]): Promise<number> {
    if (!this.persist) return 0;
    try {
      const raw = await fs.readFile(this.sessionFile, 'utf8');
      const parsed = sessionFileSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        warnings.push('Saved session was unreadable and has been ignored.');
        return 0;
      }
      if (parsed.data.cwd.toLowerCase() !== this.cwd.toLowerCase()) {
        return 0;
      }
      this.conversation = parsed.data.messages as ChatMessage[];
      if (parsed.data.profile) {
        const profile = getProfile(parsed.data.profile);
        if (profile) {
          this.profileId = profile.id;
          this.config.temperature = profile.temperature;
          this.config.maxTokens = profile.maxTokens;
        }
      }
      if (parsed.data.plan) this.planSteps = parsed.data.plan;
      if (parsed.data.usage) {
        this.usage.totals = { ...parsed.data.usage };
        this.usage.byModel = {};
        if (this.usage.totals.calls > 0) {
          this.usage.byModel[parsed.data.model] = { ...parsed.data.usage };
        }
      }
      if (this.conversation.length > 0) {
        this.emitNotice(
          `Restored ${this.conversation.length} messages from your previous session. /clear starts fresh.`,
          'info',
        );
      }
      return this.conversation.length;
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code !== 'ENOENT') warnings.push(`Could not restore the previous session: ${err.message}`);
      return 0;
    }
  }

  async dispose(): Promise<void> {
    this.abort();
    await this.saveSession();
    await stopAllBackground();
  }
}

function dedupe(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const key = path.resolve(item).toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

export async function createSession(options: SessionOptions): Promise<CreateSessionResult> {
  const session = new Session(options);
  const { restoredMessages, warnings } = await session.initialize();
  return { session, restoredMessages, warnings };
}

export type { ToolCall, Usage, ChatMessage };
