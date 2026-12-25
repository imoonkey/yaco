# API Contracts

Request/response contracts and refresh semantics for the workflow API.

## Owns

- Detailed request/response shapes beyond the route table
- SSE event protocol and refresh channel semantics

## Does Not Own

- Route paths and HTTP methods (see [../backend/routes.md](../backend/routes.md))
- Entity type definitions (see [types.md](types.md))

## Related Code

`ui/src/hooks/useSSE.ts`, `ui/src/hooks/useApi.ts`, `server/src/lib/notify.ts`, `server/src/lib/project-watcher.ts`, `server/src/lib/notify-socket.ts`, `server/src/routes/notifications.ts`

## SSE Protocol

The server pushes these event types on two transports:

- `WS /ws/notifications` — what the UI uses. Each message is JSON, `{"event":"<type>","data":"<data>"}`, and `data` is the same string as below. Always scoped. The client sends `{"missedMs":<ms>}` at most once, when the socket opens: the server answers with each different event of that time, one time. It remembers 60 s. The client sends `{"shown":[{"project":"<name>","worktree":"<abspath>"}]}` at each change of the worktrees that it shows, with all of them: the server keeps their watches until the next such message or the end of the socket. The primary is not in the list. A message has at most 64 KB.
- `GET /api/notifications/stream` — the same events as SSE, for a page that was loaded from an older version.

The examples below show the SSE form.

### `attention` event

The live part of the projected attention snapshot changed, or the first page of Recent did. The data is the body of `GET /api/attention/feed?limit=0`, thus without Recent rows. The client handles it also in a hidden tab.

```
event: attention
data: {"needsYou":[...],"ready":[...],"recent":[],"global":{...},...}
```

-> See: [../ui/notifications.md](../ui/notifications.md#sse-delivery--notifyts)

### `ui-state:changed` event

The shared UI state changed: an ack, a clear, a dismiss or a pin of a client, or a pin that the server moved after a rename. Each client gets the event, also the one that made the change. There is no data: the client reads the state again.

### `refresh` event

Lightweight signal telling the frontend to re-fetch a specific data channel.

```
event: refresh
data: <channel>
```

Channels: `projects`, `worktrees`, `sessions`, `filetree`, `git`, `tasks`

### `refresh:scoped` event

A page on the WebSocket, or on the stream with `?scoped=1`, gets this event in place of `refresh` when the server knows which project changed (`worktrees`, `filetree`, `git`, `tasks`). A stream without the parameter always gets `refresh`. A `refresh` event is for all projects.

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

The server sends an explicit `heartbeat` event every 30 seconds to keep the connection alive through proxies.

```
event: heartbeat
data:
```

### Reconnect Behavior

When the WebSocket opens, the page asks for the events that it missed (`missedMs`, above). After a failed socket or a failed read, or more than 50 s after it asked for its data, all registered refresh callbacks fire. They also fire at once at a wake.

## Refresh Semantics

| Trigger | Channel(s) | Source |
|---------|------------|--------|
| Any file change in a project | `filetree` and `git` | project-watcher.ts |
| `.yaco/plan/tasks/**/*.json` write (task-graph edit, primary or inside a worktree) | `tasks` | project-watcher.ts (on the file write; one matcher on `TASKS_DIR`), tasks.ts (`signalTasksChange`, on app-initiated mutation) |
| `.yaco/worktrees/<slug>` top-level change | `worktrees` | project-watcher.ts |
| `.git/` change | `git` | project-watcher.ts |
| Session status change | `sessions` | project-watcher.ts (`${YACO_HOME:-~/.yaco}/sessions/*.json`), terminal.ts (Workflow shell lifecycle in `${YACO_HOME:-~/.yaco}/shell-sessions` + tmux), session-reconciler.ts (drift), sessions.ts (`signalSessionsChange`, on every mutation) |
| `projects.json` change | `projects` | project-watcher.ts |
| `schedules.json` change | `sessions` | project-watcher.ts |
| Provider log append, a tool call that starts or ends, or a piece of a reply, while a Chat reads the session | event `chat` | chat-watch.ts |

All signals of the project watcher are debounced at 200ms, at most 1s after the first event, separately for each watched checkout. A `.yaco/plan/tasks/**` write emits both `filetree` (explorer) and the dedicated `tasks` channel; the Task Graph / Gantt / detail views subscribe to `tasks` only, so unrelated file writes don't refetch the (large) task payload.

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

- The server reads one folder level for each request and has no tree cache
- A project or worktree switch shows the last known root, or a skeleton, until the root is read
- Background refresh updates the tree without blocking the UI
- A focus of the window and a wake refresh at once

## Revision-Aware File Content API

The file content endpoints use mtime-based revision tracking for conflict detection.

### Read: `GET /api/files/:project/content?path=...`

Response: `{ content: string, path: string, revision: number, readOnly?: true }`. `readOnly`: the file is not UTF-8 text.

`revision` is the file's `mtimeMs` at read time.

### Write: `PUT /api/files/:project/content?path=...`

Request: `{ content: string, baseRevision?: number }`

- If `baseRevision` is omitted: no revision check. A file that is not UTF-8 text still gets 415
- A file that does not exist is created (201)
- If `baseRevision` is provided: server compares against current `mtimeMs`
  - Match → write succeeds, returns `{ revision: number }` (new mtime)
  - Mismatch → returns HTTP 409 `{ error: "revision conflict", currentRevision: number }`

The frontend's `useWorkspaceState` hook stores the revision from reads and sends it on saves to detect concurrent edits (e.g. agent writing to a file while the user has unsaved changes).
