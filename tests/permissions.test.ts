import { describe, it, expect } from 'vitest';
import { PermissionBroker, type PermissionRequest } from '../src/security/permissions.js';

const base: PermissionRequest = {
  id: 'req-1',
  tool: 'write_file',
  risk: 'write',
  action: 'Write src/app.ts',
  rememberKey: 'write_file:write',
};

describe('PermissionBroker', () => {
  it('always allows reads in every mode', async () => {
    for (const mode of ['readonly', 'ask', 'autonomous'] as const) {
      const broker = new PermissionBroker({ mode });
      const outcome = await broker.check({ ...base, risk: 'read', action: 'Read src/app.ts' });
      expect(outcome.allowed).toBe(true);
    }
  });

  it('blocks writes and commands in readonly mode even when a handler allows them', async () => {
    const broker = new PermissionBroker({ mode: 'readonly', handler: async () => ({ allow: true }) });
    expect((await broker.check(base)).allowed).toBe(false);
    expect((await broker.check({ ...base, risk: 'exec' })).allowed).toBe(false);
    expect((await broker.check(base)).reason).toMatch(/read-only/i);
  });

  it('denies writes without an interactive handler', async () => {
    const broker = new PermissionBroker({ mode: 'ask' });
    const outcome = await broker.check(base);
    expect(outcome.allowed).toBe(false);
    expect(outcome.reason).toMatch(/--yes|interactive/i);
  });

  it('asks for writes and can remember a non-dangerous decision', async () => {
    let asked = 0;
    const broker = new PermissionBroker({
      mode: 'ask',
      handler: async () => {
        asked += 1;
        return { allow: true, remember: true };
      },
    });
    expect((await broker.check(base)).allowed).toBe(true);
    expect(asked).toBe(1);
    const second = await broker.check(base);
    expect(second.allowed).toBe(true);
    expect(second.remembered).toBe(true);
    expect(asked).toBe(1);
  });

  it('never remembers dangerous actions', async () => {
    let asked = 0;
    const broker = new PermissionBroker({
      mode: 'autonomous',
      handler: async () => {
        asked += 1;
        return { allow: true, remember: true };
      },
    });
    const dangerous: PermissionRequest = {
      ...base,
      risk: 'dangerous',
      action: 'Delete C:\\Windows\\System32',
      rememberKey: 'delete:dangerous',
    };
    expect((await broker.check(dangerous)).allowed).toBe(true);
    expect((await broker.check(dangerous)).allowed).toBe(true);
    expect(asked).toBe(2);
    expect(broker.history.filter((entry) => entry.allowed).length).toBe(2);
  });

  it('still asks for alwaysAsk actions in autonomous mode', async () => {
    let asked = 0;
    const broker = new PermissionBroker({
      mode: 'autonomous',
      handler: async () => {
        asked += 1;
        return { allow: false };
      },
    });
    const outcome = await broker.check({ ...base, tool: 'run_command', risk: 'exec', alwaysAsk: true, action: 'npm install left-pad' });
    expect(outcome.allowed).toBe(false);
    expect(asked).toBe(1);
  });

  it('lets safe writes run unattended in autonomous mode', async () => {
    const broker = new PermissionBroker({ mode: 'autonomous' });
    expect((await broker.check(base)).allowed).toBe(true);
    expect((await broker.check({ ...base, risk: 'exec' })).allowed).toBe(true);
  });

  it('records an audit trail and caps it', async () => {
    const lines: string[] = [];
    const broker = new PermissionBroker({ mode: 'readonly', audit: (line) => lines.push(line) });
    await broker.check({ ...base, risk: 'read', action: 'Read a' });
    await broker.check({ ...base, risk: 'write', action: 'Write b' });
    expect(lines[0]).toMatch(/^ALLOW read/);
    expect(lines[1]).toMatch(/^DENY write/);
    expect(broker.history).toHaveLength(2);
  });
});
