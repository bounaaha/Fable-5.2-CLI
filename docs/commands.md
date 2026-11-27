# Slash commands

FABLE 5.2 recognizes the following slash commands. Arguments are tokenized with quote and escape support.

## Session

- `/help [command]` — list commands or describe one.
- `/clear` (alias `/reset`) — clear conversation history.
- `/compact [instructions]` — summarize history.
- `/cost` — token usage and estimated cost.
- `/status` — agent, API, project and session status.
- `/exit` (aliases `/quit`, `/q`) — leave FABLE.

## Configuration

- `/model [id | list]` — show or change the Groq model.
- `/config [show | set <key> <value> | save | path]` — inspect and edit settings.
- `/permissions [readonly | ask | autonomous]` — permission mode.
- `/add-dir <directory>` — approve another working directory.
- `/doctor` — run diagnostics.

## Project

- `/init` — analyze the project and write `FABLE.md`.
- `/plan <task>` — draft an implementation plan.
- `/review [focus]` — read-only code review.
- `/test [args]` — detect and run the test suite.
- `/commit [message]` — stage all changes and commit (with approval).
- `/memory [show | add [fact|decision|issue] <text> | forget <n> | edit | reload | path]` — manage memory.

## Agents

- `/agents [list | show <id> | run <id> <task> | <id> <task>]` — list, inspect or run subagents.

## Unknown commands

FABLE suggests close matches for typos and prints the full list for `/`.
