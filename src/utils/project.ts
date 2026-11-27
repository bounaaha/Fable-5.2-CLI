import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathExists } from './fsx.js';

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

export interface ProjectInfo {
  packageJson?: Record<string, unknown>;
  scripts: Record<string, string>;
  packageManager: PackageManager;
  testCommand?: { command: string; runner: string };
  buildCommand?: { command: string; runner: string };
  lintCommand?: { command: string; runner: string };
  language: string[];
}

export async function readPackageJson(cwd: string): Promise<Record<string, unknown> | undefined> {
  try {
    const raw = await fs.readFile(path.join(cwd, 'package.json'), 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export async function detectPackageManager(cwd: string): Promise<PackageManager> {
  if (await pathExists(path.join(cwd, 'pnpm-lock.yaml'))) return 'pnpm';
  if (await pathExists(path.join(cwd, 'yarn.lock'))) return 'yarn';
  if (await pathExists(path.join(cwd, 'bun.lockb')) || (await pathExists(path.join(cwd, 'bun.lock')))) return 'bun';
  return 'npm';
}

export async function inspectProject(cwd: string): Promise<ProjectInfo> {
  const packageJson = await readPackageJson(cwd);
  const scripts = ((packageJson?.scripts as Record<string, string>) ?? {}) as Record<string, string>;
  const packageManager = await detectPackageManager(cwd);
  const deps = {
    ...((packageJson?.dependencies as Record<string, string>) ?? {}),
    ...((packageJson?.devDependencies as Record<string, string>) ?? {}),
  };
  const hasDep = (name: string): boolean => Object.prototype.hasOwnProperty.call(deps, name);
  const language = new Set<string>();

  if (packageJson) {
    if (hasDep('typescript')) language.add('TypeScript');
    if (hasDep('react')) language.add('React');
    if (hasDep('next')) language.add('Next.js');
    if (hasDep('vue')) language.add('Vue');
    if (hasDep('svelte')) language.add('Svelte');
    if (hasDep('express')) language.add('Express');
    if (hasDep('ink')) language.add('Ink');
  }
  if (await pathExists(path.join(cwd, 'Cargo.toml'))) language.add('Rust');
  if (await pathExists(path.join(cwd, 'go.mod'))) language.add('Go');
  if (await pathExists(path.join(cwd, 'pyproject.toml')) || (await pathExists(path.join(cwd, 'requirements.txt')))) {
    language.add('Python');
  }
  if (await pathExists(path.join(cwd, 'pom.xml')) || (await pathExists(path.join(cwd, 'build.gradle')))) {
    language.add('Java');
  }

  let testCommand: ProjectInfo['testCommand'];
  const testScript = scripts.test?.trim();
  if (testScript && !/no test specified/i.test(testScript)) {
    testCommand = {
      command: packageManager === 'npm' ? 'npm test' : `${packageManager} test`,
      runner: 'package.json script',
    };
  } else if (hasDep('vitest') || (await pathExists(path.join(cwd, 'vitest.config.ts'))) || (await pathExists(path.join(cwd, 'vitest.config.js')))) {
    testCommand = { command: 'npx --no-install vitest run', runner: 'vitest' };
  } else if (hasDep('jest') || (await pathExists(path.join(cwd, 'jest.config.js')))) {
    testCommand = { command: 'npx --no-install jest', runner: 'jest' };
  } else if (
    (await pathExists(path.join(cwd, 'pyproject.toml'))) ||
    (await pathExists(path.join(cwd, 'pytest.ini'))) ||
    (await pathExists(path.join(cwd, 'tests')))
  ) {
    testCommand = { command: 'python -m pytest -q', runner: 'pytest' };
  } else if (await pathExists(path.join(cwd, 'Cargo.toml'))) {
    testCommand = { command: 'cargo test', runner: 'cargo test' };
  } else if (await pathExists(path.join(cwd, 'go.mod'))) {
    testCommand = { command: 'go test ./...', runner: 'go test' };
  } else if ((await pathExists(path.join(cwd, 'pom.xml')))) {
    testCommand = { command: 'mvn test', runner: 'maven' };
  }

  let buildCommand: ProjectInfo['buildCommand'];
  const buildScript = scripts.build?.trim();
  if (buildScript) {
    buildCommand = {
      command: packageManager === 'npm' ? 'npm run build' : `${packageManager} run build`,
      runner: 'package.json script',
    };
  } else if (hasDep('typescript') || (await pathExists(path.join(cwd, 'tsconfig.json')))) {
    buildCommand = { command: 'npx --no-install tsc --noEmit', runner: 'tsc' };
  } else if (await pathExists(path.join(cwd, 'Cargo.toml'))) {
    buildCommand = { command: 'cargo build', runner: 'cargo' };
  } else if (await pathExists(path.join(cwd, 'go.mod'))) {
    buildCommand = { command: 'go build ./...', runner: 'go' };
  }

  let lintCommand: ProjectInfo['lintCommand'];
  const lintScript = scripts.lint?.trim();
  if (lintScript) {
    lintCommand = {
      command: packageManager === 'npm' ? 'npm run lint' : `${packageManager} run lint`,
      runner: 'package.json script',
    };
  }

  return {
    packageJson,
    scripts,
    packageManager,
    testCommand,
    buildCommand,
    lintCommand,
    language: [...language],
  };
}

export async function projectSnapshot(cwd: string, maxChars = 12_000): Promise<string> {
  const info = await inspectProject(cwd);
  const parts: string[] = [];
  if (info.packageJson) {
    const pkg = info.packageJson;
    parts.push(
      `package.json:\n${JSON.stringify(
        {
          name: pkg.name,
          version: pkg.version,
          scripts: pkg.scripts,
          dependencies: pkg.dependencies,
          devDependencies: pkg.devDependencies,
        },
        null,
        2,
      )}`,
    );
  }
  if (info.testCommand) parts.push(`Detected test command: ${info.testCommand.command}`);
  if (info.buildCommand) parts.push(`Detected build command: ${info.buildCommand.command}`);
  for (const file of ['README.md', 'pyproject.toml', 'Cargo.toml', 'go.mod']) {
    const full = path.join(cwd, file);
    if (await pathExists(full)) {
      try {
        const raw = await fs.readFile(full, 'utf8');
        parts.push(`${file} (excerpt):\n${raw.slice(0, 2500)}`);
      } catch {
        // Ignore unreadable files.
      }
    }
  }
  return parts.join('\n\n').slice(0, maxChars);
}
