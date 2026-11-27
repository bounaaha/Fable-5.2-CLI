import { PERMISSION_MODES, type PermissionMode } from '../config/schema.js';

export interface CliArgs {
  help: boolean;
  version: boolean;
  setup: boolean;
  doctor: boolean;
  /** Prompt text for one-shot mode. Empty string means "read stdin". */
  print: string | undefined;
  printMode: boolean;
  yes: boolean;
  readOnly: boolean;
  permissionMode: PermissionMode | undefined;
  model: string | undefined;
  cwd: string | undefined;
  noAnimation: boolean;
  json: boolean;
  errors: string[];
}

const DEFAULT: CliArgs = {
  help: false,
  version: false,
  setup: false,
  doctor: false,
  print: undefined,
  printMode: false,
  yes: false,
  readOnly: false,
  permissionMode: undefined,
  model: undefined,
  cwd: undefined,
  noAnimation: false,
  json: false,
  errors: [],
};

/** Parses CLI arguments without a dependency. Throws are avoided on purpose. */
export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { ...DEFAULT, errors: [] };
  const pending: string[] = [];

  for (let index = 0; index < argv.length; index++) {
    const raw = argv[index]!;

    if (raw === '--') {
      pending.push(...argv.slice(index + 1));
      break;
    }

    if (!raw.startsWith('-')) {
      pending.push(raw);
      continue;
    }

    const [flag, inline] = splitFlag(raw);
    const value = (): string | undefined => {
      if (inline !== undefined) return inline;
      const next = argv[index + 1];
      if (next !== undefined && !next.startsWith('-')) {
        index += 1;
        return next;
      }
      return undefined;
    };

    switch (flag) {
      case '-h':
      case '--help':
        args.help = true;
        break;
      case '-v':
      case '-V':
      case '--version':
        args.version = true;
        break;
      case '--setup':
        args.setup = true;
        break;
      case '--doctor':
        args.doctor = true;
        break;
      case '-p':
      case '--print': {
        args.printMode = true;
        const text = value();
        args.print = text ?? '';
        break;
      }
      case '-y':
      case '--yes':
        args.yes = true;
        break;
      case '--read-only':
      case '--readonly':
        args.readOnly = true;
        break;
      case '--permission-mode': {
        const mode = value();
        if (!mode) {
          args.errors.push('--permission-mode requires a value: readonly, ask, or autonomous.');
        } else if (!(PERMISSION_MODES as readonly string[]).includes(mode)) {
          args.errors.push(`Unknown permission mode "${mode}". Use: ${PERMISSION_MODES.join(', ')}.`);
        } else {
          args.permissionMode = mode as PermissionMode;
        }
        break;
      }
      case '--model': {
        const model = value();
        if (!model) args.errors.push('--model requires a model id, e.g. openai/gpt-oss-120b.');
        else args.model = model;
        break;
      }
      case '--cwd': {
        const dir = value();
        if (!dir) args.errors.push('--cwd requires a directory.');
        else args.cwd = dir;
        break;
      }
      case '--no-animation':
        args.noAnimation = true;
        break;
      case '--json':
        args.json = true;
        break;
      case '--color':
        // Accepted for compatibility; Ink handles color automatically.
        value();
        break;
      default:
        args.errors.push(`Unknown option ${flag}. Run fable --help.`);
    }
  }

  if (pending.length > 0) {
    const text = pending.join(' ').trim();
    if (args.printMode) {
      args.print = args.print ? `${args.print} ${text}`.trim() : text;
    } else if (text) {
      // A bare prompt implies one-shot mode, like `fable "fix the tests"`.
      args.printMode = true;
      args.print = text;
    }
  }

  if (args.readOnly) args.permissionMode = 'readonly';
  if (args.yes && !args.permissionMode) args.permissionMode = 'autonomous';

  return args;
}

function splitFlag(raw: string): [string, string | undefined] {
  if (!raw.startsWith('--')) return [raw, undefined];
  const eq = raw.indexOf('=');
  if (eq === -1) return [raw, undefined];
  return [raw.slice(0, eq), raw.slice(eq + 1)];
}

export function helpText(): string {
  return `FABLE 5.2 — Your Autonomous AI Coding Agent

USAGE
  fable                        start the interactive agent
  fable "fix the failing tests"  one-shot task
  fable -p "explain src/core"  one-shot task, print result
  cat task.md | fable -p       read the task from stdin

OPTIONS
  -p, --print [text]           non-interactive: run one task and exit
  -y, --yes                    approve safe actions automatically (dangerous still ask)
      --read-only              inspect files only; never write or run commands
      --permission-mode <mode> readonly | ask | autonomous
      --model <id>             override the Groq model for this run
      --cwd <dir>              run against another directory
      --setup                  save your Groq API key to ~/.fable/.env
      --doctor                 diagnose installation and connectivity
      --no-animation           skip the welcome animation
      --json                   machine-readable output in print mode
  -h, --help                   show this help
  -v, --version                show the version

ENVIRONMENT
  GROQ_API_KEY                 required; create one at https://console.groq.com/keys
  FABLE_MODEL                  default model override
  FABLE_PERMISSION_MODE        default permission mode
  FABLE_THEME                  orange | amber | mono
  FABLE_HOME                   state directory (default: ~/.fable)

Inside the agent, type /help for the full command list.`;
}
