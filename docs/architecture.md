# Architecture

FABLE 5.2 is a single Node.js process with three layers:

## 1. CLI (`src/cli`)

Parses arguments, loads configuration, optionally runs setup/doctor/print mode, and otherwise mounts the Ink/React UI. Non-interactive mode attaches a console renderer and a permission policy that never auto-approves dangerous actions.

## 2. Session controller (`src/core/session.ts`)

Owns the conversation, provider, tool registry, memory, permissions and persistence. Exposes `send`, `runAgentTask`, `runTool`, `requestPermission`, `compact`, `clear`, and event emitters consumed by the UI.

## 3. Agent loop (`src/core/agent.ts`)

For each turn: fit messages into the context window, call the provider, stream deltas, execute tool calls (with duplicate-call guarding), append results, and repeat until the model stops or the step limit is reached. Usage is accumulated per provider call.

## Supporting modules

- **Providers** (`src/providers`) — dependency-free SSE client for Groq with retry/backoff and classified errors.
- **Tools** (`src/tools`) — zod-validated tool definitions with `assess` hooks for dynamic risk.
- **Security** (`src/security`) — `PathGuard`, `PermissionBroker`, `assessCommand`.
- **Memory** (`src/memory`) — `FABLE.md` plus structured JSON memory.
- **UI** (`src/ui`) — Ink components, theme, markdown renderer, syntax highlighter, input.
- **Commands** (`src/commands`) — slash command registry and implementations.

## Data flow (one turn)

1. UI calls `session.send(text)`.
2. Session pushes the user message, auto-compacts if needed, builds the system prompt.
3. `runAgentTurn` streams from Groq; on tool calls, executes them through the registry (permission check first).
4. Tool results are appended and the loop continues.
5. On completion, the session persists messages and usage; the UI renders the final assistant message.

## Safety invariants

- Tools never receive an unvalidated path; `PathGuard.resolve` runs first.
- Every mutating tool goes through `PermissionBroker.check`.
- Dangerous actions are never remembered.
- Child processes inherit a scrubbed environment.
- FABLE's own state directory is protected from all tools.
