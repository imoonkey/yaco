# Data Model Overview

Source-of-truth boundaries for the workflow system's data.

## Owns

- Mapping of which layer owns which data
- Clarifying where shared state lives and how it flows

## Does Not Own

- Type definitions (see [types.md](types.md))
- API request/response shapes (see [api-contracts.md](api-contracts.md))
- Persistence format details (see [persistence.md](persistence.md))

## Related Code

`ui/src/types.ts`, `ui/src/hooks/useWorkspaceState.ts`, `server/src/lib/projects.ts`

## Source-of-Truth Boundaries

| Data | Owner | Storage | Consumers |
|------|-------|---------|-----------|
| Project list | Server | `${YACO_HOME:-~/.yaco}/projects.json` | Frontend (via API) |
| Task graph | Source artifact | `.yaco/plan/tasks/**/tasks.json` | Tasks API → Frontend |
| Task artifact bundles | Source artifact | `.yaco/plan/all/**` with `.yaco/plan/{active,backlog,archive}` symlink views | Editor, design skills (opaque doc folders — not parsed by the server) |
| Attention feed | Server projection | `events.jsonl` + ack/clear watermarks + live snapshot | Attention engine → `attention` SSE / `GET /attention/feed` → Frontend |
| Session list | Server | State files, read for each request | Frontend (via API) |
| Session status | yaco agent / Workflow shell state + tmux | State files + live tmux checks (incl. `crashed`) | Server poller → Frontend |
| File tree | Filesystem | Live read; client state | Frontend |
| Git status | git CLI | Live query | Frontend (via API) |
| Workspace UI state | Frontend | localStorage | Frontend only |
| Open file drafts | Frontend | In-memory (React state) | Frontend only |

## Data Flow

```
Filesystem (`projects.json`, `tasks.json`, `events.jsonl`)
  → fs.watch / recursive watchers
  → Server reads on demand
  → SSE refresh signal → Frontend re-fetches
  → React state update → UI render
```

```
yaco agent state files / Workflow shell state files + tmux
  → Watcher; the reconciler checks each 60 s, or 8 s while a session starts or works
  → SSE refresh signal on changes; the client also polls each 30 s
  → Server reads the state files for each request
  → Frontend re-fetches → UI render
```

## Ownership Rules

- **`yaco project` writes**: project registry; the server runs it
- **Server writes**: attention events (`events.jsonl`, via the attention engine)
- **Frontend writes**: localStorage workspace state, file content (via API), file operations (via API), task mutations (via Tasks API, which spawns `yaco task set|rm|archive --json` and unwraps the envelope)
- **Agent writes**: tasks (via the same `yaco task` CLI surface)
- **Neither rewrites the other's owned state directly** — all cross-boundary mutations go through the API
