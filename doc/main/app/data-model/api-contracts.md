# API Contracts

Request/response contracts and refresh semantics for the workflow API.

## Owns

- Detailed request/response shapes beyond the route table
- SSE event protocol and refresh channel semantics

## Does Not Own

- Route paths and HTTP methods (see [../backend/routes.md](../backend/routes.md))
- Entity type definitions (see [types.md](types.md))

## Related Code

`ui/src/hooks/useSSE.ts`, `ui/src/hooks/useApi.ts`, `server/src/lib/notify.ts`, `server/src/lib/project-watcher.ts`, `server/src/routes/notifications.ts`

## SSE Protocol

The server pushes these event types on the `/api/notifications/stream` SSE connection:

### `attention` event

The live part of the projected attention snapshot changed, or the first page of Recent did. The data is the body of `GET /api/attention/feed?limit=0`, thus without Recent rows. The client handles it also in a hidden tab.

```
event: attention
data: {"needsYou":[...],"ready":[...],"recent":[],"global":{...},...}
```

-> See: [../ui/notifications.md](../ui/notifications.md#sse-delivery--notifyts)

### `ui-state:changed` event

A client changed the shared UI state (an ack, a clear, a dismiss or a pin). Each client gets the event, also the one that made the change. There is no data: the client reads the state again.

### `refresh` event

Lightweight signal telling the frontend to re-fetch a specific data channel.

```
event: refresh
data: <channel>
```

Channels: `projects`, `worktrees`, `sessions`, `filetree`, `git`, `tasks`

### `refresh:scoped` event

A page that opens the stream with `?scoped=1` gets this event in place of `refresh` when the server knows which project changed (`worktrees`, `filetree`, `git`, `tasks`). A page without the parameter always gets `refresh`. A `refresh` event is for all projects.

```
event: refresh:scoped
data: {"channel":"git","scopes":[{"project":"yaco"},{"project":"yaco","worktree":"/abs/path"}]}
```

`worktree` is the value of `?worktree=` that the page sent. A scope without it is the primary checkout, and also concerns the worktrees of the project: they share its git data and can link to its files.

### `chat` event

The provider log of a session that a visible Chat reads, or what runs in that session, has changed. The data is the session handle, never content: the client reads `/api/sessions/:handle/chat`. There is no debounce in the client.

```
event: chat
data: <handle>
```

-> See: [../ui/chat-view.md](../ui/chat-view.md#transcript)

### `heartbeat` event

The server sends an explicit `heartbeat` SSE event (not a comment) every 30 seconds to keep the connection alive through proxies.

```
event: heartbeat
data:
```

### Reconnect Behavior

On EventSource reconnect (`open` event), all registered refresh callbacks fire to catch up on missed state.

## Refresh Semantics

| Trigger | Channel(s) | Source |
|---------|------------|--------|
| File create/delete/rename in project | `filetree` | project-watcher.ts |
| `.yaco/plan/tasks/**/*.json` write (task-graph edit, primary or inside a worktree) | `tasks` | project-watcher.ts (on the file write; one matcher on `TASKS_DIR`), tasks.ts (`invalidateTasksCache`, on app-initiated mutation) |
| `.yaco/worktrees/<slug>` top-level change | `worktrees` | project-watcher.ts |
| `.git/` change | `git` | project-watcher.ts |
| Session status change | `sessions` | project-watcher.ts (`${YACO_HOME:-~/.yaco}/sessions/*.json`, filtered by `sessionPath`), terminal.ts (Workflow shell lifecycle in `${YACO_HOME:-~/.yaco}/shell-sessions` + tmux), session-reconciler.ts (drift), sessions.ts (`invalidateSessionsCache`, on every mutation) |
| `projects.json` change | `projects` | project-watcher.ts |
| Provider log append, a tool call that starts or ends, or a piece of a reply, while a Chat reads the session | event `chat` | chat-watch.ts |

Project-watcher filesystem events (`filetree`, `git`, `projects`) are debounced at 200ms, at most 1s after the first event, separately for each watched checkout. A `.yaco/plan/tasks/**` write emits both `filetree` (explorer) and the dedicated `tasks` channel; the Task Graph / Gantt / detail views subscribe to `tasks` only, so unrelated file writes don't refetch the (large) task payload.

## Polling Fallbacks

Each frontend hook has a safety-net polling interval in case SSE disconnects:

| Hook | Fallback interval | SSE channel |
|------|-------------------|-------------|
| `useProjects()` | 60s | `projects` |
| `useUsage()` | 60s | — |
| `useSessions()` / `useSessionCounts()` | 30s | `sessions` |
| `useFileTree()` | 60s | `filetree` |
| `useGitStatus()` | 30s | `git` |
| `useFileState()` (open files) | 60s, not in a hidden document | `filetree` |
| `useTaskGraph()` / `useTaskData()` | 60s | `tasks` |
| `useChatTranscript()` | 1s busy, 4s idle | event `chat` |

## File Tree Caching

- Server caches the built tree per project in memory
- Cache invalidated on structural filesystem changes (rename/create/delete)
- Client caches per project and shows the cached tree immediately on project switch
- Background refresh updates the tree without blocking the UI
- Focus/visibility events trigger immediate refresh

## Revision-Aware File Content API

The file content endpoints use mtime-based revision tracking for conflict detection.

### Read: `GET /api/files/:project/content?path=...`

Response: `{ content: string, path: string, revision: number }`

`revision` is the file's `mtimeMs` at read time.

### Write: `PUT /api/files/:project/content?path=...`

Request: `{ content: string, baseRevision?: number }`

- If `baseRevision` is omitted: unconditional write (force save)
- If `baseRevision` is provided: server compares against current `mtimeMs`
  - Match → write succeeds, returns `{ ok: true, revision: number }` (new mtime)
  - Mismatch → returns HTTP 409 `{ error: "revision conflict", currentRevision: number }`

The frontend's `useWorkspaceState` hook stores the revision from reads and sends it on saves to detect concurrent edits (e.g. agent writing to a file while the user has unsaved changes).
