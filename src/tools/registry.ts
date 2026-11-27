import { z } from 'zod';
import type { ToolSchema } from '../providers/types.js';
import type {
  AnyTool,
  ToolContext,
  ToolRunResult,
  ToolAssessment,
} from './types.js';
import { redactSecrets } from '../utils/redact.js';
import { truncate } from '../utils/text.js';
import { debugLog } from '../utils/logger.js';

export class ToolRegistry {
  private tools = new Map<string, AnyTool>();

  register(tool: AnyTool): this {
    if (this.tools.has(tool.name)) {
      throw new Error(`Tool "${tool.name}" is already registered.`);
    }
    this.tools.set(tool.name, tool);
    return this;
  }

  registerAll(tools: AnyTool[]): this {
    for (const tool of tools) this.register(tool);
    return this;
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  get(name: string): AnyTool | undefined {
    return this.tools.get(name);
  }

  list(): AnyTool[] {
    return [...this.tools.values()];
  }

  names(): string[] {
    return [...this.tools.keys()];
  }

  schemas(): ToolSchema[] {
    return this.list().map((tool) => {
      const json = z.toJSONSchema(tool.schema, { io: 'input' }) as Record<string, unknown>;
      delete json.$schema;
      return {
        name: tool.name,
        description: tool.description,
        parameters: json,
      };
    });
  }

  /** Validates, authorizes and executes a tool call. Never throws. */
  async run(name: string, rawArgs: string | object, ctx: ToolContext): Promise<ToolRunResult> {
    const started = Date.now();
    const tool = this.tools.get(name);
    if (!tool) {
      return {
        tool: name,
        ok: false,
        output: `Unknown tool "${name}". Available tools: ${this.names().join(', ')}`,
        durationMs: Date.now() - started,
        error: 'unknown_tool',
      };
    }

    let parsedArgs: unknown;
    try {
      const candidate =
        typeof rawArgs === 'string'
          ? rawArgs.trim() === ''
            ? {}
            : JSON.parse(rawArgs)
          : rawArgs;
      parsedArgs = tool.schema.parse(candidate);
    } catch (error) {
      const message =
        error instanceof z.ZodError
          ? error.issues.map((i) => `${i.path.join('.') || 'args'}: ${i.message}`).join('; ')
          : error instanceof Error
            ? error.message
            : String(error);
      return {
        tool: name,
        ok: false,
        output: `Invalid arguments for ${name}: ${message}. Fix the arguments and try again.`,
        durationMs: Date.now() - started,
        error: 'invalid_args',
      };
    }

    let assessment: ToolAssessment = {};
    try {
      if (tool.assess) assessment = await tool.assess(parsedArgs, ctx);
    } catch (error) {
      return {
        tool: name,
        ok: false,
        output: redactSecrets(error instanceof Error ? error.message : String(error), [ctx.config ? process.env.GROQ_API_KEY ?? '' : '']),
        durationMs: Date.now() - started,
        error: 'assessment_failed',
      };
    }

    const risk = assessment.risk ?? tool.risk;
    const action = assessment.action ?? tool.action(parsedArgs);
    const detail = assessment.detail ?? tool.detail?.(parsedArgs);
    const alwaysAsk = assessment.alwaysAsk ?? false;

    if (!tool.internal) {
      const outcome = await ctx.permissions.check({
        id: `${name}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        tool: name,
        risk,
        action,
        detail,
        alwaysAsk,
        rememberKey: assessment.rememberKey ?? `${name}:${risk}`,
      });
      if (!outcome.allowed) {
        return {
          tool: name,
          ok: false,
          denied: true,
          output: `Permission denied: ${outcome.reason ?? 'the user declined this action.'} Do not retry this exact action; adjust your plan or ask the user how to proceed.`,
          durationMs: Date.now() - started,
          error: 'permission_denied',
        };
      }
    }

    if (ctx.signal.aborted) {
      return {
        tool: name,
        ok: false,
        output: 'Aborted before execution.',
        durationMs: Date.now() - started,
        error: 'aborted',
      };
    }

    try {
      const result = await tool.execute(parsedArgs, ctx);
      const limit = tool.maxOutputChars ?? 30_000;
      const clean = redactSecrets(result.output ?? '', process.env.GROQ_API_KEY ? [process.env.GROQ_API_KEY] : []);
      return {
        tool: name,
        ok: result.ok,
        output: truncate(clean, limit, '\n…[tool output truncated]'),
        meta: result.meta,
        durationMs: Date.now() - started,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      debugLog('tool', `${name} failed`, { message });
      return {
        tool: name,
        ok: false,
        output: redactSecrets(message, process.env.GROQ_API_KEY ? [process.env.GROQ_API_KEY] : []),
        durationMs: Date.now() - started,
        error: 'execution_failed',
      };
    }
  }
}
