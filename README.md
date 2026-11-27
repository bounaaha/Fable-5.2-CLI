# FABLE 5.2 — Your Autonomous AI Coding Agent

FABLE 5.2 is a terminal-first AI coding agent. It runs in your shell, reads and edits real files, executes real commands, manages git, maintains project memory, and delegates work to specialized subagents — all through a premium dark/orange terminal UI. It is powered by Groq (`openai/gpt-oss-120b`) with streaming responses and tool calling.

FABLE is not a chatbot wrapper: every action goes through real file, shell and git operations with permission checks, path guards and secret redaction.

## Highlights

- **Real agent loop** — streams text, calls tools, observes results, iterates up to 40 steps.
- **Real tools** — `read_file`, `write_file`, `edit_file`, `delete_path`, `list_files`, `glob_files`, `search_content`, `run_command`, `git`, `update_plan`, `remember`, `delegate`.
- **Six specialized subagents** — coder, debugger, researcher, architect, reviewer, tester (same model, different role prompts and tool permissions).
- **Three permission levels** — `readonly`, `ask` (default), `autonomous`. Dangerous actions (deletes, installs, secrets, system dirs) always require explicit approval.
- **Project memory** — `FABLE.md` plus a structured memory file, injected into every turn.
- **Slash commands** — `/help /init /add-dir /agents /clear /compact /model /config /cost /status /doctor /memory /plan /review /test /commit /exit`.
- **Windows-first** — PowerShell, Windows Terminal, VS Code terminal; also works on macOS/Linux.
- **Cost tracking** — token usage and estimated USD cost per session.
- **Session persistence** — conversation restored per working directory.

## Requirements

- Node.js **20.11+** (tested on Node 24).
- A Groq API key from <https://console.groq.com/keys>.
- Git (optional but recommended).
- Windows 10/11, macOS or Linux.

## Installation

```powershell
git clone https://github.com/bounaaha/Fable-5.2-CLI
cd fable
npm install
npm run build
npm link
```

> If `npm link` fails with `EPERM` on Windows, npm's default prefix points at `C:\Program Files\nodejs`. Point it at a writable folder first:
>
> ```powershell
> npm config set prefix "$env:USERPROFILE\.npm-global"
> npm run build
> npm link
> ```
>
> Then add `$env:USERPROFILE\.npm-global` to your `PATH` (User environment variables) so `fable` resolves in new terminals.

After linking, `fable` is available globally.

## First-time setup (API key)

Never commit or paste your key into source. Store it once, globally:

```powershell
fable --setup
```

`--setup` reads the key with hidden input, verifies it against Groq, and writes it to `~/.fable/.env` (mode `0600` on POSIX; ACL-inherited on Windows). FABLE never logs or prints the key.

You can also create a per-project `.env` in your project root:

```env
GROQ_API_KEY=gsk_...
```

Project `.env` takes precedence over the global one.

## Usage

```powershell
cd C:\path\to\your\project
fable
```

The welcome screen animates in, then you get the `❯` prompt. Type a task in plain English, or use a slash command.

One-shot / non-interactive mode:

```powershell
fable "explain the auth flow in src/"
fable -p "list every TODO and suggest fixes"
fable --read-only -p "audit src/ for security issues"
fable -y -p "run the tests and fix failures"
cat task.md | fable -p
fable -p "summarize this repo" --json
```

Useful flags:

| Flag | Meaning |
|---|---|
| `-p, --print [text]` | Run one task non-interactively and exit. |
| `-y, --yes` | Auto-approve safe actions (dangerous ones still ask). |
| `--read-only` | Inspect only; no writes or commands. |
| `--permission-mode <mode>` | `readonly`, `ask`, or `autonomous`. |
| `--model <id>` | Override the Groq model for this run. |
| `--cwd <dir>` | Run against another directory. |
| `--setup` | Save your Groq API key to `~/.fable/.env`. |
| `--doctor` | Diagnose installation and connectivity. |
| `--no-animation` | Skip the welcome animation. |
| `--json` | Machine-readable output in print mode. |

## Slash commands

Run `/help` inside FABLE for the full list. Summary:

**Session**
- `/help [command]` — list or describe commands.
- `/clear` (alias `/reset`) — clear conversation history.
- `/compact [instructions]` — summarize history to free context.
- `/cost` — token usage and estimated cost.
- `/status` — agent, API, project and session status.
- `/exit` (alias `/quit`, `/q`) — leave FABLE.

**Configuration**
- `/model [id|list]` — show or change the model.
- `/config [show|set|save|path]` — inspect and edit settings.
- `/permissions [readonly|ask|autonomous]` — permission mode.
- `/add-dir [path]` — approve another working directory.
- `/doctor` — run diagnostics.

**Project**
- `/init` — analyze the project and write `FABLE.md`.
- `/plan <task>` — draft an implementation plan.
- `/review [focus]` — read-only code review.
- `/test [args]` — detect and run the test suite.
- `/commit [message]` — stage all changes and commit (with approval).
- `/memory [show|add|forget|edit|reload|path]` — manage project memory.

**Agents**
- `/agents [list|show|run]` — list, inspect or run specialized subagents.

## Permission modes

| Mode | Behavior |
|---|---|
| `readonly` | Read files and search only. No writes, no commands. |
| `ask` (default) | Every write and command requires approval. |
| `autonomous` | Safe writes and commands run unattended. |

**Dangerous actions always require explicit approval in every mode**: recursive/forced deletes, disk and boot changes, registry and account changes, force push, package installs, remote code execution, elevation, secret/credential access, writes outside approved roots, and anything FABLE's command assessor flags.

When a permission prompt appears: `↑/↓` to choose, `Enter` to confirm, `y` allow once, `a` allow for the session, `n` deny, `Esc` cancel. Dangerous actions cannot be remembered for the session.

## Specialized agents

All agents share the same Groq model but have distinct role prompts and tool permissions:

| Agent | Max steps | Purpose |
|---|---|---|
| `coder` | 40 | Implement features and fixes. |
| `debugger` | 30 | Reproduce and fix bugs. |
| `researcher` | 20 | Read-only exploration and explanation. |
| `architect` | 25 | Design and planning. |
| `reviewer` | 20 | Code review for correctness and security. |
| `tester` | 30 | Tests and coverage. |

The main agent delegates automatically when useful, or you can run one explicitly:

```
/agents run reviewer Review src/core for error-handling gaps
/agents show tester
```

## Project memory

- `FABLE.md` at the project root holds instructions every turn. Generate it with `/init`, or edit it with `/memory edit`.
- `.fable/memory.json` stores structured facts, decisions and issues (`/memory add decision "..."`).
- `.fable/` also holds session state, settings and plans. It is gitignored by default; FABLE never lets tools touch it.

## Configuration

Precedence (lowest to highest): defaults < `~/.fable/config.json` < `<project>/.fable/config.json` < environment variables < CLI flags.

Environment variables: `GROQ_API_KEY`, `FABLE_MODEL`, `FABLE_BASE_URL`, `FABLE_TEMPERATURE`, `FABLE_MAX_TOKENS`, `FABLE_MAX_STEPS`, `FABLE_CONTEXT_WINDOW`, `FABLE_PERMISSION_MODE`, `FABLE_THEME`, `FABLE_HOME`.

Inspect and edit:

```
/config
/config set temperature 0.4
/config set model openai/gpt-oss-20b
/config save
```

## Keyboard shortcuts (interactive mode)

- `Enter` — send.
- `↑ / ↓` — prompt history (or suggestion navigation).
- `Tab` — complete a slash command.
- `Ctrl+C` — stop the current turn; twice to exit.
- `Ctrl+D` — exit (when idle).
- `Ctrl+L` — clear the screen.
- `Esc` — dismiss suggestions / cancel input.

## Security model

- **Path guard** resolves symlinks, blocks traversal outside approved roots, blocks system directories, secret directories (`.ssh`, `.aws`, `.gnupg`, …) and FABLE's own state dir.
- **Secret files** (`.env`, `*.pem`, `id_rsa`, …) trigger an approval prompt even in autonomous mode.
- **Command assessor** flags destructive, admin, install, remote-execution and credential-access patterns; installs and admin actions always ask.
- **Child processes** do not inherit `GROQ_API_KEY` or any `FABLE_*` variable.
- **Secret redaction** scrubs the key and common secret patterns from all tool output and logs.
- **Dangerous actions are never remembered** for the session.

## Development

```powershell
npm run dev          # tsx src/cli/main.tsx
npm run typecheck    # tsc --noEmit
npm test             # vitest run (100 tests)
npm run test:watch   # vitest
npm run doctor       # node dist/cli/main.js --doctor
```

Project layout:

```
src/
  agents/        subagent definitions
  cli/           argument parsing, setup, console renderer, entry point
  commands/      slash command registry and implementations
  config/        schema and layered config loading
  core/          agent loop, session controller, context, cost, compaction
  memory/        FABLE.md and structured project memory
  providers/     Groq streaming client
  security/      path guard, command assessor, permission broker
  tools/         file, shell, git, session tools
  ui/            Ink/React components, theme, markdown, input
  utils/         filesystem, process, text, redact, diff, logger
tests/           vitest suites (config, paths, permissions, tools, shell, git,
                 context, agent, groq, commands, markdown)
```

## Troubleshooting

- **`GROQ_API_KEY is not set`** — run `fable --setup` or add the key to `.env`.
- **`fable` is not recognized** — check your npm prefix is on `PATH` (see Installation).
- **Groq API unreachable** — run `fable --doctor`; check proxy/firewall and key validity.
- **Model does not support tool calling** — switch with `/model openai/gpt-oss-120b`.
- **Context overflow** — FABLE auto-compacts; use `/compact` manually if needed.
- **Stale session** — `/clear` starts fresh; sessions are stored in `~/.fable/projects/`.

## License

MIT.
