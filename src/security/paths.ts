import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { isDirectory, isFile } from '../utils/fsx.js';

export class PathSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PathSecurityError';
  }
}

const SECRET_FILE_PATTERNS: RegExp[] = [
  /^\.env$/i,
  /^\.env\.(?!example$|sample$|template$|dist$).+/i,
  /\.(pem|key|pfx|p12|keystore|jks)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /^\.npmrc$/i,
  /^\.netrc$/i,
  /^\.git-credentials$/i,
  /^credentials(\.json)?$/i,
  /^secrets?\.(json|ya?ml|toml)$/i,
  /^service-account.*\.json$/i,
  /^\.htpasswd$/i,
];

const SECRET_DIR_NAMES = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.azure',
  '.kube',
  '.password-store',
  'gcloud',
  'credentials',
]);

const BLOCKED_DIR_NAMES = new Set(['.git', 'node_modules']);

const SYSTEM_ROOTS = [
  process.env.SystemRoot ?? 'C:\\Windows',
  process.env.ProgramFiles ?? 'C:\\Program Files',
  process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
  process.env.ProgramData ?? 'C:\\ProgramData',
].filter(Boolean);

function norm(p: string): string {
  return path.resolve(p).replace(/\\/g, '/').toLowerCase();
}

function isInside(parent: string, child: string): boolean {
  const p = norm(parent);
  const c = norm(child);
  return c === p || c.startsWith(p.endsWith('/') ? p : `${p}/`);
}

export interface PathGuardOptions {
  cwd: string;
  extraRoots?: string[];
  /** Internal state dirs that tools must never touch. */
  protectedDirs?: string[];
}

/**
 * Resolves and validates every filesystem path a tool receives.
 * Prevents traversal outside approved roots, blocks access to secrets,
 * and resolves symlinks before checking containment.
 */
export class PathGuard {
  readonly cwd: string;
  private roots: string[];
  private protectedDirs: string[];

  constructor(options: PathGuardOptions) {
    this.cwd = path.resolve(options.cwd);
    this.roots = dedupe([this.cwd, ...(options.extraRoots ?? [])].map((r) => path.resolve(r)));
    this.protectedDirs = (options.protectedDirs ?? []).map((r) => path.resolve(r));
  }

  get approvedRoots(): string[] {
    return [...this.roots];
  }

  addRoot(dir: string): void {
    const resolved = path.resolve(dir);
    if (!this.roots.some((r) => norm(r) === norm(resolved))) {
      this.roots.push(resolved);
    }
  }

  removeRoot(dir: string): void {
    const resolved = norm(dir);
    this.roots = this.roots.filter((r) => norm(r) !== resolved);
  }

  /** Resolve a user/model supplied path, optionally requiring existence. */
  async resolve(input: string, opts: { mustExist?: boolean; type?: 'file' | 'dir' } = {}): Promise<string> {
    if (typeof input !== 'string' || input.trim() === '') {
      throw new PathSecurityError('A non-empty path is required.');
    }
    if (input.includes('\0')) {
      throw new PathSecurityError('Path contains a null byte.');
    }
    const expanded = expandHome(input.trim());
    const absolute = path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(this.cwd, expanded);

    // Resolve symlinks for existing paths so a link cannot escape the root.
    let real = absolute;
    try {
      real = await fs.realpath(absolute);
    } catch {
      try {
        const parent = await fs.realpath(path.dirname(absolute));
        real = path.join(parent, path.basename(absolute));
      } catch {
        real = absolute;
      }
    }

    this.assertInsideRoots(real, input);
    this.assertNotProtected(real);

    if (opts.mustExist) {
      const present = opts.type === 'file' ? await isFile(real) : opts.type === 'dir' ? await isDirectory(real) : await exists(real);
      if (!present) {
        throw new PathSecurityError(`Path does not exist${opts.type ? ` or is not a ${opts.type}` : ''}: ${input}`);
      }
    }
    return real;
  }

  /** Resolve a directory the user explicitly wants to approve as a new root. */
  async resolveNewRoot(input: string): Promise<string> {
    if (!input || input.includes('\0')) throw new PathSecurityError('A valid directory path is required.');
    const expanded = expandHome(input.trim());
    const absolute = path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(this.cwd, expanded);
    let real: string;
    try {
      real = await fs.realpath(absolute);
    } catch {
      throw new PathSecurityError(`Directory does not exist: ${input}`);
    }
    const stat = await fs.stat(real);
    if (!stat.isDirectory()) throw new PathSecurityError(`Not a directory: ${input}`);
    const parsed = path.parse(real);
    if (norm(real) === norm(parsed.root)) {
      throw new PathSecurityError('Refusing to approve a filesystem root.');
    }
    if (norm(real) === norm(os.homedir())) {
      throw new PathSecurityError('Refusing to approve the entire home directory. Choose a project folder.');
    }
    this.assertNotProtected(real);
    return real;
  }

  /** Synchronous containment check for values already resolved. */
  assertInsideRoots(absolute: string, original = absolute): void {
    if (!this.roots.some((root) => isInside(root, absolute))) {
      throw new PathSecurityError(
        `Path "${original}" is outside the approved working directories (${this.roots.join(', ')}). Use /add-dir to approve another directory.`,
      );
    }
  }

  assertNotProtected(absolute: string): void {
    for (const dir of this.protectedDirs) {
      if (isInside(dir, absolute)) {
        throw new PathSecurityError(
          `Path "${absolute}" is FABLE's internal state directory and cannot be accessed by tools.`,
        );
      }
    }
    const segments = path.resolve(absolute).split(/[\\/]/).filter(Boolean);
    if (segments.some((s) => BLOCKED_DIR_NAMES.has(s))) {
      // Reading is handled by tools that permit it explicitly; writes never.
      // We only hard-block *writes* later via assertWritable.
    }
    const home = os.homedir();
    const sensitiveDirs = [
      path.join(home, '.ssh'),
      path.join(home, '.aws'),
      path.join(home, '.gnupg'),
      path.join(home, '.azure'),
      path.join(home, '.kube'),
      path.join(home, '.config', 'gcloud'),
    ];
    for (const dir of sensitiveDirs) {
      if (isInside(dir, absolute)) {
        throw new PathSecurityError(`Access to sensitive directory "${dir}" is blocked.`);
      }
    }
    for (const dir of SYSTEM_ROOTS) {
      if (isInside(dir, absolute) && !isInside(dir, this.cwd)) {
        throw new PathSecurityError(`Access to system directory "${dir}" is blocked.`);
      }
    }
  }

  /** True when the path looks like it holds credentials. */
  isSecretPath(absolute: string): boolean {
    const parts = path.resolve(absolute).split(/[\\/]/).filter(Boolean);
    const base = parts[parts.length - 1] ?? '';
    if (parts.some((part) => SECRET_DIR_NAMES.has(part.toLowerCase()))) return true;
    return SECRET_FILE_PATTERNS.some((re) => re.test(base));
  }

  isGitInternal(absolute: string): boolean {
    return path.resolve(absolute).split(/[\\/]/).some((seg) => seg === '.git');
  }

  /** Extra guard for destructive operations. */
  assertDestructiveSafe(absolute: string): void {
    const resolved = path.resolve(absolute);
    const home = path.resolve(os.homedir());
    if (norm(resolved) === norm(home)) {
      throw new PathSecurityError('Refusing to delete the user home directory.');
    }
    const parsed = path.parse(resolved);
    if (norm(resolved) === norm(parsed.root)) {
      throw new PathSecurityError('Refusing to delete a filesystem root.');
    }
    if (norm(resolved) === norm(this.cwd)) {
      throw new PathSecurityError('Refusing to delete the active working directory.');
    }
    for (const root of this.roots) {
      if (norm(root) === norm(resolved)) {
        throw new PathSecurityError(`Refusing to delete approved root "${root}".`);
      }
    }
    for (const dir of this.protectedDirs) {
      if (isInside(dir, resolved) || isInside(resolved, dir)) {
        throw new PathSecurityError('Refusing to delete FABLE internal state.');
      }
    }
    this.assertInsideRoots(resolved);
  }

  assertWritable(absolute: string): void {
    this.assertInsideRoots(absolute);
    this.assertNotProtected(absolute);
    if (this.isGitInternal(absolute)) {
      throw new PathSecurityError('Direct writes inside .git are blocked. Use the git tool instead.');
    }
  }
}

function exists(p: string): Promise<boolean> {
  return fs.access(p).then(() => true).catch(() => false);
}

function dedupe(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const key = norm(item);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

export function expandHome(input: string): string {
  if (input === '~') return os.homedir();
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    return path.join(os.homedir(), input.slice(2));
  }
  return input;
}
