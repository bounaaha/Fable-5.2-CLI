import type { PermissionMode } from '../config/schema.js';

export type Risk = 'read' | 'write' | 'exec' | 'dangerous';

export interface PermissionRequest {
  id: string;
  tool: string;
  risk: Risk;
  /** Short imperative description, e.g. "Write src/app.tsx". */
  action: string;
  /** Extra context rendered in the approval panel (command, path, diff summary). */
  detail?: string;
  /** Key for "allow for this session" (never used for dangerous actions). */
  rememberKey?: string;
  /** Secrets, installs, or other actions that must always be confirmed. */
  alwaysAsk?: boolean;
  reasons?: string[];
}

export interface PermissionAnswer {
  allow: boolean;
  remember?: boolean;
  reason?: string;
}

export type PermissionHandler = (request: PermissionRequest) => Promise<PermissionAnswer>;

export interface PermissionOutcome {
  allowed: boolean;
  reason?: string;
  remembered?: boolean;
}

/**
 * Enforces the three permission levels.
 *
 * readonly     reads only (secrets still require confirmation)
 * ask          confirm every write/command (default)
 * autonomous   writes and safe commands run unattended; dangerous actions,
 *              installs and secret access still require explicit approval
 */
export class PermissionBroker {
  mode: PermissionMode;
  private handler: PermissionHandler | undefined;
  private remembered = new Set<string>();
  private audit: (line: string) => void;
  readonly history: Array<{ at: string; request: PermissionRequest; allowed: boolean; reason?: string }> = [];

  constructor(options: {
    mode: PermissionMode;
    handler?: PermissionHandler;
    audit?: (line: string) => void;
  }) {
    this.mode = options.mode;
    this.handler = options.handler;
    this.audit = options.audit ?? (() => undefined);
  }

  setHandler(handler: PermissionHandler | undefined): void {
    this.handler = handler;
  }

  setMode(mode: PermissionMode): void {
    this.mode = mode;
  }

  clearRemembered(): void {
    this.remembered.clear();
  }

  async check(request: PermissionRequest): Promise<PermissionOutcome> {
    const needsApproval = this.requiresApproval(request);

    if (!needsApproval) {
      this.record(request, true);
      return { allowed: true };
    }

    // read-only mode can never mutate or execute, regardless of approval.
    if (this.mode === 'readonly' && request.risk !== 'read') {
      const reason = 'Read-only mode: modifications and commands are disabled.';
      this.record(request, false, reason);
      return { allowed: false, reason };
    }

    if (request.risk === 'dangerous' || request.alwaysAsk) {
      // Dangerous actions are never remembered for the session.
    } else if (request.rememberKey && this.remembered.has(request.rememberKey)) {
      this.record(request, true, 'remembered for this session');
      return { allowed: true, remembered: true };
    }

    if (!this.handler) {
      const reason =
        request.risk === 'dangerous' || request.alwaysAsk
          ? 'This action requires interactive approval, but none is available.'
          : `Permission denied: cannot confirm "${request.action}" without an interactive terminal. Re-run with --yes or /permissions autonomous.`;
      this.record(request, false, reason);
      return { allowed: false, reason };
    }

    const answer = await this.handler(request);
    if (answer.allow && answer.remember && request.rememberKey && request.risk !== 'dangerous' && !request.alwaysAsk) {
      this.remembered.add(request.rememberKey);
    }
    this.record(request, answer.allow, answer.reason);
    return { allowed: answer.allow, reason: answer.reason };
  }

  private requiresApproval(request: PermissionRequest): boolean {
    if (request.alwaysAsk) return true;
    if (request.risk === 'dangerous') return true;
    if (request.risk === 'read') return false;

    if (this.mode === 'readonly') return true;
    if (this.mode === 'ask') return true;
    // autonomous
    return false;
  }

  private record(request: PermissionRequest, allowed: boolean, reason?: string): void {
    this.history.push({ at: new Date().toISOString(), request, allowed, reason });
    if (this.history.length > 200) this.history.shift();
    this.audit(
      `${allowed ? 'ALLOW' : 'DENY'} ${request.risk} ${request.tool}: ${request.action}${
        reason ? ` (${reason})` : ''
      }`,
    );
  }
}
