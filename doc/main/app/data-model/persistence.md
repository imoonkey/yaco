# Persistence

On-disk and in-browser storage formats for the workflow system.

## Owns

- File formats and storage locations for all persisted state
- localStorage key structure

## Does Not Own

- Entity type definitions (see [types.md](types.md))
- API semantics (see [api-contracts.md](api-contracts.md))

## Related Code

`yaco-cli/core/paths` (workspace package — `cli/src/lib/core/paths/`), `server/src/lib/projects.ts`, `server/src/lib/eventsLog.ts`, `server/src/lib/attention-engine.ts`, `server/src/lib/session-reconciler.ts`, `server/src/lib/ui-state.ts`, `ui/src/hooks/usePersistence.ts`, `ui/src/hooks/useWorkspaceState.ts`, `ui/src/hooks/useLayoutState.ts`, `ui/src/hooks/useFileState.ts`, `ui/src/hooks/useAttention.ts`, `ui/src/hooks/usePinnedSessions.ts`, `ui/src/App.tsx`

## On-Disk State

### `${YACO_HOME:-~/.yaco}/` layout

All workflow-owned runtime state lives under the YACO runtime root. The root is resolved by `yaco-cli/core/paths` (`getYacoHome()`): honors `process.env.YACO_HOME` verbatim when non-empty, otherwise defaults to `~/.yaco`. The yaco agent session-state directory is rooted here too at `${YACO_HOME:-~/.yaco}/sessions/`, resolved via `sessionsDir()` — exported from the same workspace package; the agent runtime (`cli/src/lib/core/agent/`) owns writes via per-event hooks, and workflow tracks the YACO default only. `YACO_AGENT_SESSIONS_DIR` is the agent-CLI-side override (test/escape hatch) and is NOT honored on the workflow read path.

```
${YACO_HOME:-~/.yaco}/
  projects.json              # project registry
  agent-wrapper.sh           # starts each agent
  projects/                  # per-project YACO state
    <id>/
      events.jsonl           # append-only event stream (yc-events-jsonl)
  sessions/                  # yaco agent session state: <handle>.json
  running/<handle>/          # the tool calls that run now, one file each, and background.json (mode 0600)
  live-text/                 # the replies that Claude writes now, <sessionId>.jsonl, 0700; files 0600, only while a Chat reads
  answers.jsonl              # who answered which prompt, 0600; no command and no text
  asks/                      # the questions that agents have open while they work on
  prompts/                   # the open question or permission request of each agent
  agent/origins/             # who started each provider session
  accounts/<provider>/       # saved logins
  shell-sessions/            # workflow-managed tmux shell sessions: <id>.json
  cache/                     # usage numbers, and compile/: the compiled `yaco` command; safe to delete
  uploads/                   # images of chat messages, 0700; files 0600, deleted after 24 h
  ui-state/                  # cross-device shared UI state
    pinned-sessions.json     # per-project ordered session pins
    unread-watermarks.json   # attention ack/clear watermarks (REVIEW + Recent-cleared)
    dismissed-act-generations.json  # per-generation ACT dismiss tombstones (pruned to live)
  last-good/                 # projects, schedules and tasks files from before their last change
  schedules.json             # sessions to start at set times (mode 0600)
  schedule-runs/<id>/        # the last runs of a schedule, <epoch minute>.json, 0700; file 0600
  web-push.json              # VAPID key pair + push subscriptions (mode 0600)
  channels/                  # messaging channel scopes (WhatsApp, WeChat, …)
    enabled.json             # which channels are on
    <scope>/                 # one directory per channel scope
      auth.json              # the bound chat
      state.json             # subscribed sessions and the active one
      qr.txt                 # the last QR code (WeChat)
      session/               # browser profile (WhatsApp)
```

There is no boot-time legacy migration. The server expects this layout to already exist.

### `${YACO_HOME}/projects.json`

Project registry. Array of `{ id, path }` objects; `id` is the project name.

```json
[
  { "id": "workflow", "path": "/home/me/workflow" }
]
```

The server reads it (`server/src/lib/projects.ts`). Only `yaco project` writes it; the routes run that command.

### `${YACO_HOME}/projects/<id>/events.jsonl`

Append-only NDJSON event stream per registered project. **Durable source of truth** for the attention feed (Facet B), sidebar badges, and downstream channel deliveries. The actionable attention state is *projected* from this log + the live snapshot + the ack/clear watermarks every time it is computed — there is no derived inbox cache. One event per line; lines are immutable.

Line shape:

```json
{ "id": "session_idle:workflow::w-foo:2026-05-27T11:42:08.000Z", "ts": "2026-05-27T11:42:08.123Z", "kind": "session_idle", "projectId": "workflow", "sessionId": "w-foo", "payload": { "owner": "OWNED" } }
```

Known v0 event kinds (consumers MUST tolerate unknown kinds):

| Kind | When |
|---|---|
| `dispatched` | a task transitions `ready → running` and an agent session is started |
| `session_idle` | a yaco agent session transitions active → `idle` (NOT task completion; debounced ~1.5s + ≥1.5s work span) |
| `session_blocked` | a yaco agent session enters `blocked` (debounced ~1.5s) |
| `session_crashed` | a yaco agent session enters `crashed` (non-zero agent exit) |
| `task_done` | a task transitions to `done` |
| `task_blocked` | a task transitions to `blocked` |
| `verified` | `acceptCriteria` pass; task transitions to `done` |
| `verification_failed` | `acceptCriteria` fail; task transitions to `blocked/verification-failed` |
| `human_review_requested` | task requires human review; transitions to `blocked/human-review` |

Each event `id` is a stable **status-edge generation** —
`<kind>:<proj>::<subjectKey>:<enteredAt>` — derived from the session
`statusEnteredAt` / task `stateEnteredAt`. `appendEvent` is **idempotent by id**
(`eventsLog.ts`): re-appending a known id is a no-op, so a producer
restart, a safety-net re-observation, or boot reconciliation never mints a
duplicate generation.

The `payload` carries projection metadata (`sessionName`/`taskId`/`agents`/
`owner`/`exitCode`/`blockReason`) **plus `notice`** — the notification row
content (the question / permission command / idle final message / task
title). `notice` makes this log **bounded content retention**, not pure metadata:
it is sanitized + clamped to ≤2000 chars at capture (`clampNotice`,
`yaco-cli/core/agent`) — it carries the (near-)full final message for the voice
read-back — precisely because it becomes durable here. Because
`appendEvent` is idempotent by id, the edge's notice is fixed at first append —
the debounced session edge appends the fresh snapshot at fire time (it re-reads
state each recompute) so a late-filling notice is still captured (-> See: [../ui/notifications.md](../ui/notifications.md#row-anatomy--the-notice-field)).

Wired emit sites (server-owned):

| Kind | Wired by | Notes |
|---|---|---|
| `session_idle` / `session_blocked` / `session_crashed` / `task_done` / `task_blocked` | `server/src/lib/attention-engine.ts` | Change-driven edge detection vs. an in-memory cache; appended idempotently at the edge (even if it self-resolves before the next read), then projected + pushed over the `attention` SSE. Boot reconciliation id-scans the log so a crash/block during a server-down window still surfaces. |

Future emit sites (owned by `orchestrate`, which runs outside the server process):

- `dispatched`, `verified`, `verification_failed`, `human_review_requested` — to be appended by the `orchestrate` flow when it transitions task state, per design.md §Dispatch And Completion. Schema is in place; the writer module (`server/src/lib/eventsLog.ts#appendEvent`) is available for the orchestrate runner to call directly. Tracked separately from `yc-events-jsonl`.

Managed by: `server/src/lib/eventsLog.ts` (`appendEvent`, `readEvents`). Path resolution via `projectEventsFile(projectId)` from `yaco-cli/core/paths`; the `projects/<id>/` parent dir is created lazily on first append. Concurrent writers within the same Node process are serialized per file by an in-memory lock; cross-process concurrency is not expected in v0 (single Hono server).

**FIFO retention.** Every attention pass goes through all events, so `appendEvent` bounds the file: once a file passes `EVENTS_MAX_BYTES` (1 MiB) it keeps the newest `EVENTS_KEEP_BYTES` (512 KiB) of whole lines, trimmed under the write lock and swapped in by rename. Only Recent history loses rows — live ACT/REVIEW are projected from live state, and boot reconciliation re-appends a still-open generation. The trim relies on the server being the only writer; an out-of-process writer (the future `orchestrate` emit sites above) would have to take the same lock or its appends could be lost to a concurrent rename.

**A malformed line is skipped, never fatal.** `readEvents` parses line by line and drops
one that fails `JSON.parse`, so a single bad write cannot poison the stream — the events
on either side are still returned. A last line that a crash cut gets its own line end before
the next event, so that event stays. Each skip warns once with the 1-based line number and a
snippet capped at 120 characters, with control bytes rendered as U+FFFD. The bound is
deliberate: the log is parsed again after each change, so a warning must be short. The
corruption this has actually been seen from is foreign bytes prepended to a valid event —
a terminal OSC reply — which is why the snippet never emits raw control bytes.

### Damaged files

A crash or a bad bit can leave a file empty, cut or with a wrong character. No writer replaces a text that it could not read, but for the last two rows, whose loss is small:

| File | Next read | Next write |
|---|---|---|
| `projects.json`, `schedules.json`, `tasks.json` | an error that names the file and its last good copy; an empty file is damaged too | refused |
| `web-push.json`, `channels/<scope>/auth.json` | an error that names the file | refused |
| `ui-state/*.json`, `channels/enabled.json` | empty (channels off) | moves the old text to `<file>.damaged-<time>`, one line in the server log (`server/src/lib/set-aside.ts`) |
| `channels/<scope>/state.json` | moves the old text aside in the same way, then empty | a new file |
| `sessions/<handle>.json` | the session is not in the lists; `yaco agent send`, `kill` and `capture` name the file | none |
| `schedule-runs/`, `prompts/<handle>/_results.json` | as a file with no result | replaced |
| `asks/<sessionId>.<id>.json` | the question is not shown; `yaco agent ask` names the file | replaced by a question with the same id, deleted after 30 days |

`${YACO_HOME}/last-good/<absolute path>` is the text of `projects.json`, `schedules.json` and each `tasks.json` from before its last change (`cli/src/lib/core/last-good.ts`). To repair: copy it over the damaged file. The server reads the channel files one time, so restart it after a repair of those. An agent in a sandbox that cannot write there changes the file without a copy. These files, `ui-state` and the channel files are flushed to the disk before the rename; the state of a session is not, because a crash ends the session.

### `${YACO_HOME}/ui-state/pinned-sessions.json`

Per-project ordered list of pinned session names. Shape: `{ [projectName]: string[] }`. Mutex-protected writes via `server/src/lib/ui-state.ts`, which replaces each file by a rename, so a read during a write sees the old or the new file. Order is preserved across devices. A renamed session keeps its place: the attention engine replaces the name when the old one is gone, and sends `ui-state:changed`.

### `${YACO_HOME}/ui-state/unread-watermarks.json`

Monotonic attention ack/clear watermarks (Facet B REVIEW + Recent-cleared). Four maps, each `key → server-time ms`:

- `projectReadAt` — `Record<project, ms>`: ack a whole project up to a server timestamp.
- `sessionReadAt` — `Record<"${project}::${session}", ms>`: ack an owned-idle session key.
- `taskReadAt` — `Record<"${project}::${taskId}", ms>`: ack a `task_done` key. The projector does not read it: a `task_done` is only in Recent.
- `recentClearedAt` — `Record<project, ms>`: hide read/resolved/FYI Recent rows with `tsMs ≤` this.

A REVIEW generation is **unread** iff `gen.tsMs > max(projectReadAt[project], keyReadAt[scopeKey])`. Every write goes through `mergeUnreadWatermarks`, which merges **monotonic-max** (a lower or clock-skewed incoming value never lowers the stored one). Timestamps are **server-stamped** — the client never sends `Date.now()`; ack derives the cutoff server-side and clamps to now. Mutex-protected writes via `server/src/lib/ui-state.ts`.

### `${YACO_HOME}/ui-state/dismissed-act-generations.json`

A JSON array of dismissed **ACT** generation ids (`string[]`). An ACT condition is muted iff its exact `generation` is a member — a **per-generation tombstone**, not a watermark. A watermark can't express this: a future-dated/clock-skewed `statusEnteredAt` written as a cutoff would also suppress a later, correctly-dated re-entry; exact-id membership means a re-entry (new `statusEnteredAt` ⇒ new generation id) always re-surfaces. The engine **prunes the set to live `rawAct` generations each recompute** (a resolved condition's id can never recur, so its tombstone is dropped) — keeping the store bounded. Locked read-modify-write add/remove (`addDismissedActGeneration` / `removeDismissedActGenerations`) so a concurrent `/dismiss` and an engine prune can't clobber each other.

`.yaco/plan/progress.json`, `.yaco/plan/active/<bundle>/progress.json`, and `.yaco/plan/active/<bundle>/workstream.json` are not runtime inputs. The one-time migration script converts/removes them; server runtime reads `events.jsonl` only.

### `${YACO_HOME}/web-push.json`

`{ vapid: { publicKey, privateKey }, subscriptions: [{ endpoint, keys }] }`, mode 0600, written by temp file + rename (`server/src/lib/web-push/store.ts`). The key pair is made at the first use and then kept: every subscription is bound to it. A file that is not valid is an error, and the server never replaces it. At most 20 subscriptions; a new one removes the oldest. To start again, stop the server and delete the file, then turn push on again on each device.

### `${YACO_HOME}/schedules.json` and `schedule-runs/`

`schedules.json` is an array of `{id, name, project, provider, prompt, cron, session, enabled}`. A row without `session` has `new`. The server and the CLI read it for each use. `yaco schedule` is the one writer: it holds the lock `schedules.json.lock.d` and replaces the file in one step. When the file cannot be read, or one row is not valid (the `id` must be a UUID), that is an error for the whole file, and nothing writes over it. The error names the [last good copy](#damaged-files).

`schedule-runs/<id>/<epoch minute>.json` is a run. A `cron` is a cron text or a date with a time. `yaco schedule run` creates the file, empty, before the start, with a flag that fails when the file exists: that is the claim of the minute. The result (`project`, `provider`, `session`, `createdAt`, `sessionId` when it is known, or `error`, and `dueAt` for a late one, `newBecause` when the conversation could not go on) then goes into it, and `skippedAt` with `skipReason` later. When the session of a `same` schedule takes no text, the file goes again. The newest 10 files stay. An older one stays while its session is open and a run can still close it, or when it is the last one that has a session. The server touches `schedule-runs/.tick` each minute while its timer runs. The time of `schedule-runs/.look` is that of its last look for due schedules that came to its end. -> See: [../ui/schedules.md](../ui/schedules.md)

## In-Browser State

### localStorage: `yaco-ui-state`

App-level state persisted by `App.tsx`:

```json
{ "project": "workflow" }
```

The project order is in `projects.json`.

### localStorage: `yaco-workspace:<projectName>`

Per-project workspace layout state persisted by `usePersistence` (`useLayoutState` snapshot). Layout is **project-global** — a worktree has no layout meaning (design: worktree-explorer-view §P3), so the open-tab grid, sizes, and visibility are one durable shell shared across the project's worktree views. (Pre-decouple builds wrote a separate `:wt:<slug>` key; those are ignored on load — the `(project)` layout wins.) The working area is a **grid of tab groups**, so the group tree carries the editor-tab payload and the aux maps key by `instanceId`. -> See: [../frontend/state.md](../frontend/state.md#localstorage-persistence).

- `panelLayout` — the desktop panel tree (`{ version, desktop, mobile, panelState, refSize? }`); its `tabs` (group) nodes carry the editor-tab payload (`tabId`/`preview`/`pinned`, plus the per-tab md/html view `previewMode`/`splitDirection`/`splitSize`, each omitted when default) and the instance ids the maps key on (editor tabs `editor`/`editor:2…`, terminal tabs `terminal`/`terminal:2…`, groups `group:1…`). `desktop` is canonicalized into `left? · center · right?` regions on every edit (`normalizeRegions`); `panelState` is `{ files: {mode}, separateKinds? }` — `separateKinds` (off by default) persists the kind-affinity open-routing toggle; `refSize:{w,h}` records the viewport the tree's fixed `basis` px were sized for, so a load/resize at a different viewport rescales them proportionally (-> See: [../frontend/state.md](../frontend/state.md))
- `terminalBindings` — `Record<instanceId, sessionName>`
- `editorMru` / `terminalMru` — `string[]`, most-recent-first (head = active instance)
- `activeGroupId` — the explicitly-selected target group id (a focused EMPTY group survives reload; clamped to a live group on load)
- `mobilePane` — `'files' | 'editor' | 'tasks' | 'terminal'`
- `recentFiles` — `string[]`
- `layout.showSidebar` / `layout.showRightPanel` — dock/activity visibility, bidirectionally mirrored with the tree's `hidden` flags by the provider (flag→tree on Cmd+B, tree→flag on DnD); **derived from the tree at load** so the two can't contradict each other on mount (see migration below)
- `layout.showProjects` / `showExplorer` / `showChanges` / `showSessions` — section visibility (the tasks tab persists structurally inside `panelLayout.desktop` like any tab, not as a flat flag)
- `layout.showTextSearch` — Explorer body mode (`false` = file tree, `true` = cross-file text search)
- the md/html view (`previewMode` `'edit'|'preview'|'split'`, `splitDirection` `'horizontal'|'vertical'`, `splitSize` 20–80) is **per-tab** on each editor `GroupTab` (omitted when default `edit`/`horizontal`/`50`), NOT in `layout`
- `layout.autocompleteEnabled` — inline-suggestions toggle (the only editor pref that stays global)
- `layout.leftSize` / `rightSize` / `explorerSize` / `searchSize` / `changesSize` / `sessionSize` / `projectSize` — pixel sizes

**Migration on load** (pure, idempotent, no version bump): a stored **group blob** (a tree whose `tabs` nodes carry a `tabs[]` array) is normalized as-is, restoring `activeGroupId` if it still names a live group. An **old blob** (a `panels[]`/leaf tree, or the oldest flat `{openTabs,activeTab,previewTab}` blob) runs through `migrateTreeToGroups`: each old editor's `openTabs` expands into one editor tab per file (an old-editor-id → new active-tab `instanceId` map re-points `editorMru`/focus), terminal leaves become terminal tabs (ids + dirty buffers preserved), and the old `tasks` tab is dropped (Tasks is reopened with Cmd+Shift+T — no migration of its open-state). The tree is then normalized, the maps GC'd against the tree's instance ids, terminal bindings deduped one-per-session, and invalid saved sizes sanitized to visible defaults. The flat `showSidebar`/`showRightPanel` flags are then **recomputed from the canonical tree** (`sidebarVisibility`) — they and the tree are persisted independently, so trusting a stale/mismatched flag would let the provider's flag↔tree visibility mirrors fight one render out of phase on mount (React "Maximum update depth" → white screen).

### localStorage: `yaco-drafts:<projectName>`

Dirty file drafts persisted by `usePersistence`, snapshotted from `useFileState`. One record per project, an outer map **keyed by `worktreeKey`** (the worktree's absolute path; the primary checkout's key is the project root path) — each bucket holds that worktree's drafts keyed by **path** (shared across all editor instances showing that file in that worktree, design: worktree-explorer-view §P3 "File-content keying"):

```json
{
  "/abs/project/root": {
    "path/to/file.ts": { "draft": "file content...", "baseRevision": 3, "viewportLine": 42, "updatedAt": 1710936000000 }
  },
  "/abs/project/root/.yaco/worktrees/feature": {
    "other/file.ts": { "draft": "...", "baseRevision": 1, "viewportLine": 1, "updatedAt": 1710936000123 }
  }
}
```

The flush compares **every** live worktree bucket (not just the active one) with the last save of this window, and writes only the differences into the stored record. The text and the scroll position of a file count apart, so a scroll or a closed tab in one window does not write over the text of another. A save, a discard or a delete in one window takes the draft of the file out of the record; another window writes its own text back if the user typed it there, or if the disk has other text or no file. So a dirty draft in a background worktree is saved, and the drafts of another window on the same project stay. Only dirty drafts (or a non-default viewport) are persisted; empty buckets are pruned; when the storage is full, unsaved text stays before scroll positions, and the newest entries that fit stay. A toast names the files whose unsaved text did not fit.

When a worktree is removed, the page offers each of its drafts with Copy (`useGoneDrafts.ts`). A draft stays in the record until the user copies it or closes the offer; after a reload it is offered again.

**Migration on load** (`loadDraftsByWorktree`, runs once at mount before any save): legacy single-bucket blobs fold into the abspath-keyed record — the legacy primary `yaco-drafts:<project>` `{ files }` blob into the project-root bucket, and each legacy `yaco-drafts:<project>:wt:<suffix>` into its worktree's abspath bucket (a post-P1 abspath suffix verbatim, a pre-P1 slug resolved to `<projectPath>/.yaco/worktrees/<slug>`). A newer multi-bucket bucket wins over a stale legacy fold; duplicate legacy keys for one worktree merge newer-`updatedAt`-per-path. `commitDraftMigration` then retires the legacy `:wt:` keys (after persisting the merged record) so a cleared draft can't resurrect.

### In-Memory Only (not persisted)

- Diff of the open path: one for each editor tab body
- File tree client cache: per-project `FileNode[]`
- Clean file states: files with `status: 'clean'` are re-fetched from server on mount

## Cross-Device Shared State vs Per-Device

State is split between server files (shared across devices via REST + SSE) and `localStorage` (per-device).

**Shared (server, `${YACO_HOME}/ui-state/`):**
- Attention ack/clear watermarks (REVIEW read state + Recent-cleared cutoffs)
- Dismissed ACT generations (per-generation tombstones; pruned to live each recompute)
- Pinned sessions and their order, keyed by project

**Per-device (`localStorage`):**
- Workspace group tree (editor-tab payload) + per-instance terminal bindings / MRU + active group (`yaco-workspace:<project>`)
- Editor drafts, keyed by path (`yaco-drafts:<project>`)
- `mobilePane` selection
- Start time of each session by its name, for each project, of the last poll of any window (`yaco-session-ids-by-project`), so that a rename from before a reload is found, and one window moves the stored chat draft
- Theme

### REST endpoints

| Method | Path | Purpose |
|--------|------|---------|
| `GET`    | `/api/attention/feed?limit=&before=` | Bounded/paginated Recent history + the full live snapshot (needsYou/ready/badges). `limit=0` gives the live part alone. Cursor is the opaque composite `nextBefore` |
| `POST`   | `/api/attention/ack` | `{ scope: 'project'\|'session'\|'task', project, key? }` — server-stamped, monotonic-max ack |
| `POST`   | `/api/attention/clear` | `{ project }` — set the project's monotonic `recentClearedAt` |
| `POST`   | `/api/attention/dismiss` | `{ project, kind: 'session'\|'task', key, generation }` — tombstone one ACT generation (a question of `yaco agent ask` is deleted in place of that); exact live `needsYou` match required (204 match, 409 stale). Writes no watermark |
| `POST`   | `/api/attention/answer` | `{ generation, option }` — answer a question of `yaco agent ask` |
| `GET`    | `/api/ui-state/pinned-sessions?project=<p>` | Read pinned sessions for a project |
| `PUT`    | `/api/ui-state/pinned-sessions?project=<p>` | Replace pinned sessions for a project |

### SSE events

| Event | Payload | Trigger |
|-------|---------|---------|
| `attention`        | live part of the `AttentionSnapshot`, no Recent rows | engine projected a new state (push; handled directly so it reaches hidden tabs) |
| `refresh`          | channel name            | lightweight re-fetch signal (sessions/filetree/git/…) |
| `refresh:scoped`   | channel and scopes      | the same, for the projects that it names |
| `ui-state:changed` | none                    | server-side ui-state mutation (ack/clear/pin) — all clients re-fetch their pins; the attention comes with its own push |

Hooks: `useAttention` (cold `GET /attention/feed?limit=0` + live `attention` SSE; hidden-safe interrupts; ack/clear), `usePinnedSessions` (per-project optimistic writes, a read at each `ui-state:changed` and each connect of the stream, version-tracked refetch protects in-flight edits from stale GET clobber).
