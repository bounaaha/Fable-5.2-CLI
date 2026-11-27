import path from 'node:path';

export type CommandRisk = 'safe' | 'caution' | 'dangerous';

export interface CommandAssessment {
  risk: CommandRisk;
  /** Human-readable reasons shown in the approval prompt. */
  reasons: string[];
  /** Installs or updates packages (always requires approval). */
  installs: boolean;
  /** Requests elevation / UAC. */
  admin: boolean;
}

interface Rule {
  re: RegExp;
  reason: string;
  kind?: 'dangerous' | 'admin' | 'install' | 'caution';
}

const RULES: Rule[] = [
  // Destructive filesystem operations
  { re: /\brm\s+(-[a-zA-Z]*[rR][a-zA-Z]*[fF]?|-[a-zA-Z]*[fF][a-zA-Z]*[rR]?)\b/, reason: 'recursive/forced delete', kind: 'dangerous' },
  { re: /\b(Remove-Item|Remove-ItemProperty|del|erase|rmdir|rd)\b[^\n;|]*(?:-Recurse|\/s\b|\/q\b|-Force)/i, reason: 'recursive/forced delete', kind: 'dangerous' },
  { re: /\bformat(?:\.com)?\s+[a-z]:/i, reason: 'disk formatting', kind: 'dangerous' },
  { re: /\b(diskpart|mkfs(?:\.\w+)?|fdisk|parted|bootrec|bcdedit)\b/i, reason: 'disk or boot configuration', kind: 'dangerous' },
  { re: /\bvssadmin\s+delete\b/i, reason: 'shadow copy deletion', kind: 'dangerous' },
  { re: /\b(shutdown|Stop-Computer|Restart-Computer|logoff)\b/i, reason: 'shuts down or restarts the machine', kind: 'dangerous' },
  { re: /\b(reg(?:\.exe)?\s+(?:delete|add)|Set-ItemProperty\s+HKLM:)/i, reason: 'registry modification', kind: 'dangerous' },
  { re: /\b(Set-ExecutionPolicy|takeown|icacls\b[^\n]*\/grant|cacls\b[^\n]*\/g)\b/i, reason: 'security policy / permissions change', kind: 'dangerous' },
  { re: /\bnet(?:\.exe)?\s+(?:user|localgroup)\b[^\n]*\/(?:add|delete)/i, reason: 'local account modification', kind: 'dangerous' },
  { re: /\b(wmic|Get-CimInstance)\b[^\n]*\bdelete\b/i, reason: 'WMI deletion', kind: 'dangerous' },

  // Git history / remote destruction
  { re: /\bgit\s+push\b[^\n]*(?:--force\b|-f\b|--delete\b|--mirror\b)/i, reason: 'force push or remote branch deletion', kind: 'dangerous' },
  { re: /\bgit\s+push\b/i, reason: 'publishes commits to a remote', kind: 'dangerous' },
  { re: /\bgit\s+reset\s+--hard\b/i, reason: 'discards local changes', kind: 'dangerous' },
  { re: /\bgit\s+clean\b[^\n]*-[a-z]*[fdx]/i, reason: 'deletes untracked files', kind: 'dangerous' },
  { re: /\bgit\s+(?:filter-branch|update-ref\s+-d|reflog\s+expire)\b/i, reason: 'rewrites repository history', kind: 'dangerous' },

  // Remote code execution patterns
  { re: /\b(curl|wget|Invoke-WebRequest|irm|iwr)\b[^\n|]*\|\s*(?:bash|sh|zsh|iex|Invoke-Expression|node|python|pwsh)/i, reason: 'pipes downloaded content into an interpreter', kind: 'dangerous' },
  { re: /(?:^|[\s;|&])(?:iex|Invoke-Expression)\b/i, reason: 'evaluates generated code', kind: 'dangerous' },
  { re: /\s-(?:enc|encodedcommand)\b/i, reason: 'encoded PowerShell command', kind: 'dangerous' },
  { re: /\bFromBase64String\b/i, reason: 'obfuscated command payload', kind: 'dangerous' },
  { re: /\b(Start-Process\b[^\n]*-Verb\s+RunAs|runas(?:\.exe)?\b|sudo\b)/i, reason: 'requests administrator privileges', kind: 'admin' },

  // Package installation (runs third-party install scripts)
  { re: /\b(?:npm|pnpm|yarn|bun)\s+(?:install|i|add|ci|update|upgrade)\b/i, reason: 'installs packages and may run install scripts', kind: 'install' },
  { re: /\b(?:pnpm|yarn|bun)\s+dlx\b|\bnpx\b|\bbunx\b/i, reason: 'downloads and executes a package', kind: 'install' },
  { re: /\b(?:pip|pip3|uv\s+pip)\s+install\b/i, reason: 'installs Python packages', kind: 'install' },
  { re: /\b(?:cargo\s+install|go\s+install|gem\s+install|choco\s+install|winget\s+install|scoop\s+install)\b/i, reason: 'installs system packages', kind: 'install' },
  { re: /\b(?:npm|pnpm|yarn)\s+publish\b/i, reason: 'publishes a package', kind: 'dangerous' },
  { re: /\bdocker\s+(?:system\s+prune|volume\s+rm|rm\s+-f)/i, reason: 'destructive Docker operation', kind: 'dangerous' },
  { re: /\bkubectl\s+delete\b/i, reason: 'deletes cluster resources', kind: 'dangerous' },

  // Credential exfiltration / secret access through the shell
  { re: /\$\{?env:|\bGet-ChildItem\s+Env:|\bgci\s+env:/i, reason: 'reads environment variables (may contain secrets)', kind: 'dangerous' },
  { re: /(?:^|[\s"'=])(?:\.env(?:\.[\w.-]+)?|\.npmrc|\.netrc|id_rsa|id_ed25519|credentials(?:\.json)?|\.git-credentials)\b/i, reason: 'references credential files', kind: 'dangerous' },
  { re: /(?:^|[\\/])\.ssh(?:[\\/]|$)/i, reason: 'accesses SSH keys', kind: 'dangerous' },
  { re: /\bprintenv\b|\bset\s*$/i, reason: 'dumps environment variables', kind: 'caution' },
];

/** Commands that are safe to run without additional inspection. */
const SAFE_READONLY = new Set([
  'pwd', 'cd', 'ls', 'dir', 'cat', 'type', 'echo', 'node', 'python', 'git',
  'npm', 'npx', 'pnpm', 'yarn', 'tsc', 'vitest', 'jest', 'pytest', 'cargo',
  'go', 'dotnet', 'java', 'javac', 'where', 'which', 'whoami', 'hostname',
]);

/**
 * Validates a model-generated shell command. This is a guardrail, not a
 * sandbox: FABLE still asks for approval before running shell commands
 * unless the user selected autonomous mode, and never auto-runs dangerous ones.
 */
export function assessCommand(
  command: string,
  opts: { cwd: string; extraRoots?: string[] } = { cwd: process.cwd() },
): CommandAssessment {
  const reasons: string[] = [];
  let risk: CommandRisk = 'safe';
  let installs = false;
  let admin = false;

  const text = command.replace(/\r/g, '');
  if (text.length > 8000) {
    return { risk: 'dangerous', reasons: ['command is unusually long'], installs: false, admin: false };
  }

  for (const rule of RULES) {
    if (!rule.re.test(text)) continue;
    if (rule.kind === 'admin') {
      admin = true;
      risk = 'dangerous';
    } else if (rule.kind === 'dangerous') {
      risk = 'dangerous';
    } else if (rule.kind === 'install') {
      installs = true;
      if (risk !== 'dangerous') risk = 'caution';
    } else if (risk === 'safe') {
      risk = 'caution';
    }
    if (!reasons.includes(rule.reason)) reasons.push(rule.reason);
  }

  // Writes through redirection or file cmdlets pointing outside approved roots.
  const outsideWrite = findOutsideWrite(text, opts.cwd, opts.extraRoots ?? []);
  if (outsideWrite) {
    risk = 'dangerous';
    reasons.push(`writes outside the working directory (${outsideWrite})`);
  }

  // Removing a root/home path wholesale.
  if (/\b(rm|Remove-Item|del|rd|rmdir)\b/i.test(text)) {
    const rootish = /(?:^|[\s"'])(?:~|\/|[A-Za-z]:[\\/]?)(?:[\s"']|$)/;
    if (rootish.test(text) && /\s-(?:r|recurse)|\/s\b/i.test(text)) {
      risk = 'dangerous';
      reasons.push('attempts to delete a filesystem root or home directory');
    }
  }

  // Caution for chained commands / obscure invocations.
  if (risk === 'safe') {
    const first = text.trim().split(/[\s;|&]/)[0]?.toLowerCase().replace(/^["']|["']$/g, '') ?? '';
    if (first && !SAFE_READONLY.has(first) && !first.startsWith('./')) {
      risk = 'caution';
    }
    if (/(?:^|[;&|])\s*(?:Set-Content|Add-Content|Out-File|New-Item|Copy-Item|Move-Item|Rename-Item)\b/i.test(text)) {
      risk = 'caution';
      reasons.push('modifies files');
    }
  }

  return { risk, reasons, installs, admin };
}

function findOutsideWrite(command: string, cwd: string, extraRoots: string[]): string | null {
  const roots = [cwd, ...extraRoots].map((r) => path.resolve(r).toLowerCase().replace(/\\/g, '/'));
  const re = /(?:>>?|\b(?:Out-File|Set-Content|Add-Content|New-Item|Copy-Item|Move-Item)\b[^\n;]*?(?:-Path|-Destination)?\s*)["']?((?:[A-Za-z]:[\\/]|~[\\/]|\/)[^\s"'|;)]*)/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(command)) !== null) {
    const raw = match[1];
    if (!raw) continue;
    const candidate = raw.startsWith('~')
      ? path.join(process.env.USERPROFILE ?? cwd, raw.slice(1))
      : raw;
    const abs = path.resolve(cwd, candidate).toLowerCase().replace(/\\/g, '/');
    if (!roots.some((root) => abs === root || abs.startsWith(`${root}/`))) {
      return raw;
    }
  }
  return null;
}

/** Very small heuristic used by /doctor to detect a POSIX shell. */
export function isWindows(): boolean {
  return process.platform === 'win32';
}
