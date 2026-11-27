# fable-cli
fable-cli is a Node.js command‑line interface built with React and Ink, written in TypeScript. It provides a set of commands for managing “agents”, interacting with providers (e.g., Groq), handling project configuration, and displaying rich terminal UI components such as markdown rendering and spinners.

## Stack
- **Language:** TypeScript (Node.js)  
- **Frameworks / Libraries:** React 19, Ink 8, Zod 4, dotenv  
- **Package manager:** npm  
- **Runtime versions:** not specified (use a recent Node ≥ 18)

## Commands
| Purpose | Command |
|---------|---------|
| Install dependencies | `npm install` |
| Development (run CLI with tsx) | `npm run dev` |
| Build (compile TS & post‑process) | `npm run build` |
| Start compiled CLI | `npm start` |
| Link globally after build | `npm run link` |
| Run all tests (Vitest) | `npm test` |
| Watch tests | `npm run test:watch` |
| Run live Groq test | `npm run test:live` |
| Type‑check only | `npm run typecheck` |
| Doctor (diagnostic) | `npm run doctor` |
| Lint | Unknown |

## Structure
```
src/
├─ agents/
│   └─ definitions.ts          # Agent type definitions
├─ cli/
│   ├─ args.ts                 # CLI argument parsing
│   ├─ console.ts              # Console utilities
│   ├─ main.tsx                # Entry point (tsx)
│   └─ setup.ts                # Initial setup logic
├─ commands/
│   ├─ agents.ts
│   ├─ help.ts
│   ├─ index.ts                # Command registry
│   ├─ project.ts
│   ├─ registry.ts
│   ├─ system.ts
│   └─ types.ts
├─ config/
│   ├─ load.ts                 # Loads .env & config files
│   └─ schema.ts               # Zod schema for config validation
├─ core/
│   ├─ agent.ts
│   ├─ compact.ts
│   ├─ context.ts
│   ├─ cost.ts
│   ├─ emitter.ts
│   ├─ prompt.ts
│   └─ session.ts
├─ memory/
│   └─ project.ts
├─ providers/
│   ├─ groq.ts                 # Groq API integration
│   └─ types.ts
├─ security/
│   ├─ commands.ts
│   ├─ paths.ts
│   └─ permissions.ts
├─ tools/
│   ├─ fs.ts
│   ├─ git.ts
│   ├─ index.ts
│   ├─ registry.ts
│   ├─ session.ts
│   ├─ shell.ts
│   └─ types.ts
├─ ui/
│   ├─ App.tsx
│   ├─ Highlight.tsx
│   ├─ Input.tsx
│   ├─ Logos.tsx
│   ├─ Markdown.tsx
│   ├─ Permission.tsx
│   ├─ Plan.tsx
│   ├─ StatusBar.tsx
│   ├─ Theme.tsx
│   ├─ Transcript.tsx
│   ├─ useSpinner.ts
│   └─ Welcome.tsx
├─ utils/
│   ├─ diff.ts
│   ├─ editor.ts
│   ├─ fsx.ts
│   ├─ logger.ts
│   ├─ process.ts
│   ├─ project.ts
│   ├─ redact.ts
│   └─ text.ts
scripts/
└─ postbuild.mjs               # Post‑build processing
tests/
├─ *.test.ts                    # Vitest unit tests
└─ helpers.ts
.env, .env.example               # Environment configuration
package.json, tsconfig.json, package-lock.json
```

## Conventions
- **File naming:** kebab‑case for directories, camelCase for files; `.tsx` for React/Ink components, `.ts` for logic.
- **Type safety:** Strict TypeScript (`noImplicitAny`, `strictNullChecks`). Types are exported from `src/*/types.ts`.
- **Configuration:** Loaded via `dotenv` and validated with Zod schemas (`src/config/schema.ts`).
- **Testing:** All test files live under `tests/` and use Vitest (`*.test.ts`). Run with `npm test` or `npm run test:watch`.
- **Error handling:** Errors are thrown as `Error` subclasses, caught at the CLI entry point, and displayed through Ink UI components.
- **Logging:** Centralised in `src/utils/logger.ts`; logs are plain text unless rendered in UI components.
- **UI components:** Functional Ink components, typed with React.FC, kept side‑effect free; UI helpers (e.g., spinners) live in `src/ui/`.
- **Scripts:** Build uses `tsc` then `scripts/postbuild.mjs`; dev uses `tsx` for on‑the‑fly TS execution.

## Guardrails
1. **Do not expose secrets:** Never commit or modify `.env` values; keep `.env.example` as the only reference template.
2. **Preserve command contracts:** Scripts defined in `package.json` must remain functional; adding or removing a script without updating documentation is prohibited.
3. **Maintain TypeScript integrity:** All changes must pass `npm run typecheck` and the compiled output must succeed (`npm run build`).
4. **Testing is mandatory:** New functionality must include corresponding Vitest tests; the full test suite (`npm test`) must pass with 0 failures.
5. **Do not alter generated output:** The `dist/` folder is generated; agents must not write to it or rely on its contents in source code.
6. **Respect file structure:** Keep UI components under `src/ui/`, core logic under `src/core/`, and utilities under `src/utils/`. Moving files without updating imports breaks the build.
7. **Verification steps:** After any change, run:
   - `npm install` (if dependencies changed)
   - `npm run typecheck`
   - `npm run build`
   - `npm test`
   If any step fails, revert the change.
