# Workflow App

Local-first web app for coordinating Claude Code and Codex across repos. The
app is one-user, doc-centric, file-backed, and served by a Hono backend plus a
React/Vite frontend.

## Read First

- [../doc/main/app/README.md](../doc/main/app/README.md) — app documentation map and data flows.
- [../doc/dev/app/workflow.md](../doc/dev/app/workflow.md) — run, build, test, service setup.
- [../doc/progress/app.md](../doc/progress/app.md) — imported app history.
- [../doc/main/architecture.md](../doc/main/architecture.md) — cross-component contracts with `cli/` and `agent-config/`.

## Local Shape

- `server/` — Hono API, SSE, WebSocket terminal, filesystem/tmux/yaco integration.
- `ui/` — React 19 + Vite workspace UI. Its build output is `server/ui` (the server resolves it from its own package root, and it ships there inside `yaco-app`), never `ui/dist`.
- Runtime state resolves through `${YACO_HOME:-~/.yaco}` and shared path helpers from `yaco-cli/core/paths`.
- Session **lifecycle and mutation** shell out to installed `yaco agent ... --json`; task mutations shell out to `yaco task ... --json`, project registry changes to `yaco project ... --json`, and schedule changes and starts to `yaco schedule ... --json`. These **reads** are in-process `yaco-cli` calls that spawn nothing: task lists (`core/task#readTaskList`), channel message reads (`core/agent/messages#readMessageRows`), session-list summary labels (`core/agent/summaries#readSessionSummaries`), the startable provider catalog (`core/agent#providerCatalog`), project session history (`core/agent#readProjectHistory`), chat pages and the last steps of subagents (`core/agent/transcript#readChatPage`, `#readChatImage`, `#readSubagentSteps`), the composer catalog (`core/agent/composer#readComposer`), the open prompt (`core/agent/prompts#readPromptView`), the running turn (`core/agent/live#readLiveTurn`), and schedules (`core/schedule#readScheduleList`). What may be exported for that is a contract, not a preference. -> See: [../doc/main/cli/exports.md](../doc/main/cli/exports.md)

## Rules

- Keep app implementation docs in root `doc/main/app/` and workflow docs in root `doc/dev/app/`; do not recreate tracked `app/doc`.
- Server routes return data directly on success and use `fail(c, status, error)` for failures.
- Project-scoped routes go through `withProject`; worktree routing is driven by `?worktree=<abspath>`, validated against the project root's `git worktree list`.
- UI uses Solarized semantic CSS variables from `ui/src/index.css`; avoid hardcoded UI colors.
- UI font sizes use the `--text-ui-*` token scale (`@theme static` in `ui/src/index.css`): `text-ui-*` classes or `var(--text-ui-*)` inline. Don't hardcode `text-[Npx]` or numeric `fontSize`. Weights use Tailwind `font-{normal,medium,semibold,bold}` (not inline `fontWeight: N`); multi-line text uses `--lh-tight`/`--lh-normal`. Exceptions: xterm (canvas), the task-graph `graphType.ts` constants + SVG `<text>` attrs, and decorative/relative-`em` sizes.
- Use `lucide-react` icons for UI icons.
- Use `DialogShell`, `ConfirmDialog`, and `sonner` instead of native alert/confirm flows.
- Feature-detect secure-context browser APIs before calling them directly.
