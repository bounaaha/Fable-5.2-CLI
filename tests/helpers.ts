import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PathGuard } from '../src/security/paths.js';
import { PermissionBroker } from '../src/security/permissions.js';
import { ProjectMemoryStore } from '../src/memory/project.js';
import { configSchema, type FableConfig, type PermissionMode } from '../src/config/schema.js';
import type { ToolContext } from '../src/tools/types.js';

export async function tempDir(prefix = 'fable-test-'): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

export async function removeDir(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
}

export function testConfig(overrides: Partial<FableConfig> = {}): FableConfig {
  return configSchema.parse(overrides);
}

export async function makeContext(
  cwd: string,
  options: { mode?: PermissionMode; config?: Partial<FableConfig> } = {},
): Promise<ToolContext> {
  const mode = options.mode ?? 'autonomous';
  const guard = new PathGuard({
    cwd,
    protectedDirs: [path.join(cwd, '.fable')],
  });
  const permissions = new PermissionBroker({ mode });
  const memory = new ProjectMemoryStore(cwd);
  await memory.load();
  return {
    cwd,
    guard,
    permissions,
    config: testConfig({ permissions: mode, ...options.config }),
    memory,
    signal: new AbortController().signal,
  };
}

export async function writeFile(root: string, relative: string, content: string): Promise<string> {
  const file = path.join(root, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content, 'utf8');
  return file;
}
