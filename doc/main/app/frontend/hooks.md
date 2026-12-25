# Hooks

Custom React hooks for data fetching, real-time updates, and device detection.

## Owns

- Hook API surface and behavior contracts
- Polling/SSE refresh wiring

## Does Not Own

- SSE event protocol (see [../data-model/api-contracts.md](../data-model/api-contracts.md))
- Component usage patterns (see [components.md](components.md))

## Related Code

`ui/src/hooks/*.ts`

## Lint constraints (React Compiler hook rules)

`eslint.config.js` extends `eslint-plugin-react-hooks` `flat.recommended`, which enables
the React Compiler ruleset. `npm run lint` enforces these — write hooks accordingly:

- **No ref access during render.** Don't write `ref.current = value` in the hook/component
  body; mirror latest values in an effect: `useEffect(() => { ref.current = value })`. Read
  `.current` only from callbacks/effects.
- **No `setState` synchronously in an effect.** To reset/sync state on a prop change, use the
  "adjust state during render" pattern with a state prev-tracker (`if (x !== prevX) { setPrevX(x); setY(...) }`)
  or derive the value; lazy-init via `useState(() => ...)` for mount-time computed state.
- **Exceptions** (the only sanctioned `eslint-disable react-hooks/set-state-in-effect`): hand-rolled
  data-fetching effects where state is set after `await` (no synchronous cascading render), or
  effects that must keep specific timing — kept narrow and commented at the call site.


## useWorkspaceState.ts (composition root)

Per-project workspace state management. Thin wiring layer that composes the focused hooks below and returns the combined public shape. Accepts optional `worktree` param to isolate state per worktree checkout. The working area is a **grid of tab groups**; the group tree carries the editor-tab payload and the aux maps key by `instanceId`. -> See: [state.md](state.md#workspace-hot-state--one-reducer-the-group-model) for the model.

### Decomposed into:

- **`useLayoutState.ts`** — the flat tab-group hot-state core. Exposes the `instanceReducer` (one reducer owning `panelLayout` desktop tree + `terminalBindings` + `editorMru` + `terminalMru` + `focusedPane` + `activeGroupId`) and the hook that drives it. Every structural transition (`OPEN_TAB`/`OPEN_PREVIEW_TAB`/`OPEN_BOUND_TERMINAL_TAB`/`CLOSE_GROUP_TAB`/`CLOSE_GROUP`/`SET_ACTIVE_GROUP_TAB`/`SPLIT_GROUP`/`PIN_TAB`/`BIND_TERMINAL`/`MOVE_PANE`/`FOCUS_PANE`/`MOVE_TAB`/`MOVE_GROUP`/`OPEN_ROUTED_*`, …) edits the tree, GCs the maps/MRU against it, and clamps `activeGroupId` atomically (`gcMaps`). Pure group-tab logic (`openEditorTab`/`previewEditorTab`/`removeTab`/`retargetGroup`/`closeTabsUnderGroup`) targets the group's `tabs[]`; `RETARGET_PATHS`/`CLOSE_TABS_UNDER` fan out across every group. The DnD movers `MOVE_TAB` (merge/split/reorder) and `MOVE_GROUP` (`beside`/`merge`) wrap the pure `panelLayoutModel` transforms; the `OPEN_ROUTED_*` opens call `resolveOpenTarget` for kind-affinity routing (`separateKinds`), spawning a center split via `splitCenterGroup` when the rule asks for a new group. Derives the NULLABLE selection API (`activeEditorTab`/`activeEditorTabId` over the active group, plus `editorTabByInstance`/`editorTabsInGroup`/`terminalTabsInGroup`) and the group-targeted dispatchers the command surface composes on.
- **`useFileState.ts`** — file state stored **per worktree** as `filesByWorktree: Record<worktreeKey, Record<path, FileState>>` (`worktreeKey = worktree ?? projectPath`) and **projected to the active worktree's bucket** through `files`/`filesRef` — so every relpath consumer is unchanged. All persisted buckets are seeded at mount, so a worktree switch (no remount) restores its drafts live. `dirtyTabs`/`conflictTabs`, file CRUD (hydrate, refetch, save, reconcile), and the shared-buffer GC (`gcBuffers`: keep iff referenced by some open editor tab **or** dirty). Uses `fileStateMachine.ts` for explicit state transitions.
- **`fileStateMachine.ts`** — pure state machine for file status transitions. `fileTransition(state, event)` returns new state or same reference if unchanged. `reconcileFile()` wraps server fetch results.
- **`usePersistence.ts`** — two-phase init: takes `(projectName, projectPath)`, returns `initialLayout` + the full `initialDraftsByWorktree` record (every worktree's bucket, the seed `useFileState` restores all buckets from) on mount from localStorage, then `bindSnapshots()` for ref-based debounced save + a flush at `pagehide`, at a hidden page and at unmount. Owns the **layout migration loader** (a stored group blob is normalized as-is restoring `activeGroupId`; an old `panels[]`/leaf tree or the oldest flat blob runs through the pure, idempotent `migrateTreeToGroups` — expand each old editor's `openTabs` into per-file tabs via an old→new id map that re-points `editorMru`; terminal ids + dirty buffers preserved; the old `tasks` tab dropped — then normalize + GC + dedup terminal bindings one-per-session) **and the drafts migration** (`loadDraftsByWorktree` + `commitDraftMigration`). Layout is project-global (`yaco-workspace:<project>`); drafts are one per-project record (`yaco-drafts:<project>`) bucketed by worktree abspath, flushed across all buckets and migrated from legacy `:wt:<slug>`/primary keys on first load. See [persistence.md](../data-model/persistence.md).
- **`workspaceTypes.ts`** — shared types (`WorkspaceLayout`, `PersistedState`, `FileState`, `GroupTab`/`TabsNode`, `EditorView` (legacy migration descriptor only), `FocusedPane`, the panel-layout `LayoutNode`/`WorkspacePanelLayout` model), tab guards (`isFileTab`, `isDiffTab`, `parseDiffTab`), localStorage key builders (`layoutKey`/`draftsKey`).
- **`panelLayoutModel.ts`** (`workspace/`) — the pure panel-tree model: `defaultDesktopTree` (one empty working group), payload-preserving `normalizeGroup`/`normalizeDesktopTree` (empty groups are valid; one preview per group; editor/terminal exist only as group tabs), group ops (`splitBeside`, `closeGroup`, `ensureCenterGroup`, `mapGroup`, `newInstanceId`, `firstGroupId`/`groupOf`/`tabsInGroup`), the routing primitives (`editorInstancesInOrder`/`terminalInstancesInOrder`, `resolveActiveEditor`/`resolveActiveTerminal`), and the `migrateTreeToGroups` loader migration.

### State

| Field | Type | Persisted |
|-------|------|-----------|
| `panelLayout` | `WorkspacePanelLayout` (group tree + editor-tab payload + instance ids) | localStorage (`yaco-workspace:<project>`, project-global) |
| `terminalBindings` | `Record<instanceId, sessionName>` | localStorage |
| `editorMru` / `terminalMru` | `string[]` (most-recent-first) | localStorage |
| `activeGroupId` | `string` (the explicit target group) | localStorage |
| `focusedPane` | `{ kind, instanceId }` | derived/in-memory |
| `mobilePane` | `'files' \| 'editor' \| 'tasks' \| 'terminal'` | localStorage |
| `layout` | `WorkspaceLayout` (visibility + sizes) | localStorage |
| `files` | `Record<path, FileState>` — the **active worktree's bucket** of the per-worktree store | localStorage (`yaco-drafts:<project>`, bucketed by worktree abspath) — dirty drafts, and the viewport line of files that are not at the top |

### File State Model

```typescript
type FileStatus = 'clean' | 'dirty' | 'saving' | 'conflict' | 'missing'

type FileState = {
  serverContent: string | null
  serverRevision: number | null // revision for the current serverContent
  draft: string | null        // null = clean (show disk content)
  baseRevision: number | null // file mtime — optimistic-concurrency token for save
  viewportLine: number        // source line for editor/preview sync
  status: FileStatus
  editedAt: number
  loadError: { status: number; message: string } | null
  readOnly?: boolean          // the bytes on disk are not UTF-8 text
}

// One tab in a working-area group; an editor tab carries its file/diff payload.
type GroupTab =
  | { instanceId: string; kind: 'editor'; tabId: string; preview?: boolean; pinned?: boolean;
      previewMode?: PreviewMode; splitDirection?: SplitDirection; splitSize?: number }
  | { instanceId: string; kind: 'terminal'; preview?: boolean }
  | { instanceId: string; kind: 'tasks' }
```

### Key Behaviors

- **Tree as authority**: the group tree owns group order, each group's `activeTab`, and editor-tab payload; the aux maps GC against the live tree ids on every structural transition; a read for a missing id returns the default (unbound terminal / reconciled focus).
- **Target + active-instance routing**: an open/session resolves the target group (`activeGroupId` → focused tab's group → first group); type-global commands act on `resolveActiveEditor`/`resolveActiveTerminal` (MRU head → first in document order). Both editors and terminals may be zero.
- **Shared buffers**: the active bucket is keyed by path, so two editor tabs on one file stay in sync. `gcBuffers` keeps a buffer iff referenced by an open editor tab (`editorTabPaths`) or dirty — close/reset never silently loses unsaved work. GC acts on the **active** bucket only, so a background worktree's drafts survive.
- **Per-worktree file state (design §P3)**: state lives in `filesByWorktree: Record<worktreeKey, Record<path, FileState>>` (`worktreeKey = worktree ?? projectPath`); `files`/`filesRef` project the active bucket, so every relpath consumer (editor, tab bar, save) is unchanged. The workspace **no longer remounts** on a worktree switch (P3 drop-remount — `App.tsx` keys `<Workspace>` on `project` only): all persisted buckets are **seeded at mount**, so a switch re-derives the projection from the target bucket — restoring its drafts **live** — and **re-fetches every open tab** for that worktree, so editors show the selected worktree's bytes; a draft in worktree A stays under its key and is restored on return. Seeding every bucket up front is what stops a partially-hydrated background bucket from serializing `{}` and pruning an unopened-path draft (#3b). Saves land in their **captured** worktree's bucket (the worktree read synchronously at save start), so a mid-save switch never strands `saving` nor leaks the result; `acceptDisk` clears immediately only when conflict state already holds a freshly-refetched disk revision (`serverRevision !== baseRevision`), otherwise it waits for the follow-up content fetch before discarding the draft. The fetch uses a **mount-lifetime** AbortController (not the per-worktree epoch), so the accept survives a switch into a background worktree (#3a). The whole `filesByWorktree` is exposed so the drafts-save debounce (`useWorkspaceState`) fires on background-bucket mutations too.
- **Hydration**: on mount **and on every worktree switch**, fetches server content only for open file tabs to detect conflicts.
- **One read at a time**: hydration, the open of a tab and the refetch read a file through one `coalesceEach` for each worktree visit, so a late answer never replaces a newer one. A read ends after 30 s.
- **SSE refetch**: listens on the `filetree` channel to refetch open file tabs, and each 60s without a signal, so signals that come faster than the answers never stop an answer from showing; none in a hidden document. (Working-tree content writes always route through `filetree`; the duplicate `git` subscription was dropped to halve the per-change refetch.) Conflict is content-based — a refetch raises `conflict` only when disk content actually diverges from the buffer's base, so the editor's own save echoed back (same content, new mtime) doesn't false-flag.
- **Cross-worktree race guard (design §P3)**: each read carries a per-worktree-epoch AbortController, so a switch cancels it, and captures the active `worktreeKey`, and a result whose captured key ≠ current is dropped — worktree A's bytes never reconcile into worktree B's view. `acceptDisk()` is different: it is an explicit action against a captured bucket and uses a mount-lifetime AbortController, so a worktree switch does not drop the accept. The captured-key check closes the resolved-then-switched window an abort alone can't for view-driven fetches.
- **Draft persistence**: dirty drafts for real files saved with 500ms debounce; when the storage is full, keeps unsaved text first and the newest that fits. Layout saved with 300ms debounce.
- **Stable derived state**: `dirtyTabs`/`conflictTabs` memoized on a sorted content signature so each Set keeps a stable reference until membership changes.
- **Render isolation**: `files`/`jumpRequest` and `dirtyTabs`/`conflictTabs` are exposed via the dedicated `editorBuffers`/`editorTabs` contexts (not `selection`), so a keystroke re-renders only the editor body, not terminals/sessions/tree. `filesRef` (the live per-path state, mirrored in a `useLayoutEffect`) lets tab-bar save handlers read the current draft without subscribing to per-keystroke `files`. -> See: [state.md](state.md#architecture).
- **Force save / accept disk**: `forceSave()` writes without revision check; `acceptDisk()` discards local draft from cached disk content only when that cache is known fresh, then reloads server content to catch any newer disk revision.

### Exported Types

- `FileStatus`, `FileState`, `GroupTab`, `TabsNode`, `FocusedPane`, `WorkspaceLayout`, `DEFAULT_LAYOUT`, `PersistedState` (`EditorView` survives only as the legacy migration-input descriptor)

## useApi.ts

Generic data fetching layer. All hooks follow the same pattern: immediate fetch, SSE-triggered refresh, fallback polling interval. Exports `appendWorktree(url, worktree?)` helper that appends `?worktree=<abspath>` (url-encoded) to any API URL when a worktree is selected — the value is the worktree's absolute path, validated server-side against `git worktree list`. Used by all file/git hooks. `index.html` sends the requests for the projects and for the sessions of the last project before the script is there; `fetchJson` takes these answers from `window.__ahead` in the first 10 s and before the events socket opens, by path. `usePolling` catch block sets `loading=false` on error (retains previous `data`) — prevents stuck loading state after transient network failures (e.g., sleep/wake). When its fetcher changes (another worktree), `data` is the last known answer for its `last.key` or null, `current` is false and `loading` true until the new answer. -> See: [Last known lists](state.md#last-known-lists)

### Data Hooks

| Hook | Returns | SSE Channel | Fallback |
|------|---------|-------------|----------|
| `useProjects()` | `Project[]` | `projects` | 60s |
| `useUsage()` | `ProviderUsage[]` | — | 60s |
| `useSessionCounts()` | `{ [project]: { active, total } }` | `sessions` | 30s |
| `useSessions(project?)` | `AgentSession[]` | `sessions` | 30s |
| `useFileTree(project, worktree?)` | `FileNode[]` | `filetree` | 60s |
| `useGitStatus(project, worktree?)` | `{ changes: GitChange[], stale: boolean, noRepo?, stats? }` | `git` | 30s |
| `useHistory(project)` | `HistorySession[]` | — | — |

Most data hooks return `{ data, error, refresh }`.

`useUsage` returns `{ data, error, loading, refreshing, refresh }`. Its ordinary load calls cached `GET /api/usage`; `refresh()` calls `POST /api/usage/refresh`. Separate poll and refresh sequence counters make manual refresh authoritative over an overlapping poll, while the last successful `data` stays rendered during either request. It does not poll while the document is hidden, and loads when the document is shown.

`useHistory` is on-demand only — not polled, not SSE-driven. Fetches when `refresh()` is called (each time the History tab opens, after resume/close/rename). Returns `{ data, error, loading, refresh }`.

## useActiveWorktree.ts

**Export**: `useActiveWorktree(project)` → `{ worktrees, activeWorktree, setActiveWorktree }`

The selected worktree of the active project (`null` = primary), stored in `localStorage` as `yaco-worktree:<project>`. The selection and the list change in the same commit as the project. A stored worktree that is not in the loaded list goes back to `null`.

## useProjectWorktrees.ts

Enumerates every git-registered worktree of a project (primary + linked, incl. manual/external) from the worktrees API.

**Export**: `useProjectWorktrees(projectName)` → `WorktreeInfo[]`

**WorktreeInfo**: `{ id: string, name: string, branch: string, head: string, isPrimary: boolean, dirty: boolean, ahead: number, behind: number }` — `id` is the worktree's **absolute path** (the stable identity that replaces the old slug identity).

Behavior:
- Fetches `GET /api/worktrees/:project` (git-sourced via `git worktree list`), which includes the primary checkout — so manually-created and task-less worktrees appear (unlike the old task-derived list, which only surfaced active-task-linked worktrees)
- Returns the server's list as-is (primary first); no client-side filter/dedup/sort
- A thin layer on `usePolling`: channels `filetree` + `worktrees`, 60s fallback
- The answer carries its project, so a project change shows `[]` at once and never the list of the project before
- API errors are non-fatal (the last list stays)

`useFileTree` uses lazy loading (VS Code pattern):
- Returns `{ data, error, refresh, expandDir, patchTree }`
- Initial load fetches only root-level entries (dirs have `children: []`); the last known root shows until they are there
- `expandDir(path)` fetches one directory's children on demand via `/api/files/:project/children?dir=path`
- `patchTree(fn)` exposes the tree setter for optimistic mutations from FileExplorer
- Tracks loaded directories in a `Set`; skips re-fetch for already-loaded dirs
- SSE `filetree` refresh re-fetches root + all expanded dirs in batches of 6, one cycle at a time (`coalesce`). A cycle that started before a `patchTree` changes nothing, and a folder that was opened during a cycle keeps its rows
- **Worktree race guard (design §P3)**: root load (`loadRoot`), child loads (`expandDir`), and the SSE refresh all capture their `worktree` and drop a result whose captured worktree ≠ current — on both the success and the failure path (a stale failure never `setError`s on the new worktree nor deletes its `loadedDirs`). The current-worktree ref is updated in a `useLayoutEffect`, so it is current before any fetch callback runs; a per-worktree-epoch AbortController cancels the previous worktree's in-flight loads. With no remount, the load effect also **replaces `data` with the last known root of the new worktree, or null, and clears `loadedDirs` pre-paint (`useLayoutEffect`)** on a worktree switch, so the explorer never renders the old worktree's rows (which a destructive op — delete/move/rename — would otherwise execute against the newly selected worktree).
- A focus of the window refreshes too; a wake does it through `useSSERefresh`

### Mutation Functions

Standalone async functions (not hooks):

- `addProject(name, path)`
- `reorderProjects(order)`
- `startSession(provider, projectPath, resumeId?, name?)` — when `resumeId` present, sends to server for resume. Returns resolved handle.
- `closeSession(name)`
- `renameSession(name, newName)`
- `saveFileContent(project, path, content, baseRevision?, worktree?)`
- `createFile(project, path, worktree?)`
- `createDir(project, path, worktree?)`
- `moveFile(project, sourcePath, destDir, worktree?)`
- `renameFile(project, oldPath, newPath, worktree?)`
- `deleteFile(project, path, worktree?)`
- `revealInFinder(project, path, worktree?)`
- `fetchGitDiff(project, path, base?, compare?, worktree?)` — optional ref params for compare diffs
- `fetchGitRefs(project, worktree?)` — branches, tags, recent commits (with author)
- `fetchGitCompare(project, base, compare, worktree?)` — file list between two refs

## useSSE.ts

Shared WebSocket singleton that receives the server events and dispatches them.

**Exports**:
- `addSSEListener(event, fn)` — register listener for a specific event type, returns cleanup function
- `useSSERefresh(channel, callback, scope?)` — hook that fires callback when a refresh signal arrives for the named channel. With `scope` (`{ project, worktree? }`), a signal that names only other projects or worktrees is skipped; `worktree: null` is the primary, no `worktree` is all of the project

Behavior:
- One WebSocket to `/ws/notifications` for each page. It is not an `EventSource`: a browser opens at most 6 HTTP/1.1 connections to one server for all its pages, so 6 pages would block each other request. `refresh:scoped` names the projects that changed, and `refresh` fires each callback of its channel
- Manual reconnect with exponential backoff (1s → 4s, plus a random part of the same size) when the socket closes
- When a socket opens: if the hooks asked for their data less than 50 s ago (the start of the page or a wake) and no socket and no read failed since then (`readFailed`), it asks the server only for the events that it missed (`missedMs`). Else it fires all refresh callbacks
- It tells the server which worktrees the mounted hooks show (each `scope` with a `worktree`), at each change and on each new socket, so that the server keeps their watches
- Trailing-edge debounce (150ms) on refresh events, for each channel and scope — prevents fetch cascades during rapid file changes (server already debounces at 200ms)
- Routes the `attention` event (live part of the server-projected `AttentionSnapshot`, Facet B) **directly** to listeners — not via the document-hidden-gated polling path — so a backgrounded tab still receives it and can fire OS interrupts
- Routes `ui-state:changed` and `chat` events to their listeners at once too; `refresh` events go to the callbacks of their channel, debounced
- **Wake and network recovery**: when the page becomes visible or the network returns (`online`), the stream is replaced at once, also one that looks open or waits for its next try. A stream that does not open in 10 s, or gets no heartbeat for 70 s, is replaced too. The refresh callbacks fire at once at a wake, and do not wait for the socket

## useAttention.ts

Hidden-tab-safe Facet B consumer — the single client entry point for the bell,
badges, and interrupts. Mirrors the server `AttentionSnapshot` shape (does not
import across packages).

**Export**: `useAttention(activeTarget, onItemClick?, onSpeak?)` → `{ snapshot, ackSession, ackTask, dismissNeedsYou, clear, requestPermission }`. `onSpeak(items)` (optional) gets each new batch, also in a hidden tab — drives voice read-back, -> See: [useSpeech.ts](#usespeechts) and [notifications.md](../ui/notifications.md#voice-read-back-tts).

Behavior:
- Cold mount: `GET /api/attention/feed?limit=0` for the initial snapshot. Recent is not in it: `NotificationPanel` reads it with `fetchRecent` while the bell is open.
- Live: subscribes to the `attention` SSE event directly (hidden-safe) and replaces the snapshot.
- Interrupts: a newly-seen `interrupt` item fires `toast.custom` (visible) or one `new Notification` (hidden, permission-granted only); a burst collapses to one summary; dedup by generation so reconnect/re-projection never re-toasts.
- Active-viewing guard: `visible && document.hasFocus() && attached to target` → no toast, and the interrupt is still read aloud and reported as shown; the guard auto-acks **when `group==='ready'`** — a viewed REVIEW acks, a viewed ACT (crash/block) is never auto-dismissed (it needs an explicit ✕). Read-back itself is visibility-independent (a hidden tab still speaks).
- `dismissNeedsYou(row)`: POST `/attention/dismiss` with the row's `{project,kind,key,generation}`; 204 → optimistic drop + badge−1, 409 → silent refetch (row resolved/re-entered).
- OS permission requested **only on a user gesture** (`requestPermission`, fired by the first bell open), never on mount.

The ack watermark store is on the server (the REVIEW ack). The workspace reports an active-viewing target (the focused terminal's session + whether that terminal is on screen) via `WorkspaceProvider`'s visibility report, which `App.tsx` feeds into this guard — see [app-shell.md](../ui/app-shell.md).

## useVoice.ts

Orchestrates the single-take voice-input flow on top of four pieces:
`voiceCapture.ts` (native `MediaRecorder` capture → one whole-take fallback
blob, plus an optional PCM sink),
`codexVoiceStream.ts` (one take-scoped same-origin WebSocket),
`voiceStateMachine.ts` (the `voiceReducer` + selectors), and the split
[`/api/voice/transcribe` + `/api/voice/format`](../backend/routes.md#voice) routes.

`voiceCapture.ts` keeps MediaRecorder canonical for every caller. An optional
sink adds a parallel AudioWorklet side channel: it starts with the actual
`AudioContext.sampleRate`, receives ordered little-endian PCM16 frames of at
most 1024 samples, and drains its final partial frame during `stop()`. Sink or
worklet failure is reported to that side channel without invalidating the
fallback Blob. Codex supplies the sink; Groq omits it and creates no
`AudioContext` or worklet.

When a recording ends without `stop()` (the microphone went away, a recorder
error), the module stops the tracks and calls `onEnded` once. `stop()` then still
gives the audio up to that time. The hook ends the take as at Stop, so the audio is
transcribed.

`codexVoiceStream.ts` owns only browser socket state for one take. It queues at
most 4 MiB / 1024 frames before server `ready`, sends binary PCM in order, and
accepts only strict `ready`, `final`, or `failed` messages. The browser never
sees Codex auth or the hidden upstream schema; close, error, timeout, malformed
messages, and overflow all become one `null` result that selects cached-Blob
fallback.

**Export**: `useVoice(onChatText)` → `{ capability, availableProviders, provider, setProvider, formatterAvailable, autoFormat, setAutoFormat, state, elapsedMs, appendText, target, errorMessage, notice, failure, open, record, retarget, stop, retry, format, confirm, copy, discard, closeTray, markTargetLost }`. The shape is the tray-facing contract `ComposeTray`/`VoiceControl` consume — see [components.md](components.md). `format(text)` runs the formatter over arbitrary draft text (the tray's **Format** button), returning the polished text (or the input unchanged on failure).

### Flow

There is no mid-recording segmentation: a take is one continuous recording that the
user ends, or that ends by itself after 5 minutes. It is transcribed once, then **appended** to the compose draft
(the tray owns the editable text and consumes `appendText: {text, key}` on key
change). Multiple takes append in sequence; the tray also opens empty for
type/paste with no recording at all.

- **Capability** — on mount: `checkBrowserCapability()` (secure context + `getUserMedia` + `MediaRecorder`), then fail-closed parsing of `GET /api/voice/status` for the two provider capabilities, formatter capability, and `maxUploadBytes`. At least one STT provider must be available to gate `record()` (not `open()` — type/paste works without a mic). While the server cannot do voice, the hook asks again each 30 s and when the page is shown.
- **Preferences** — `yaco.voiceProvider` stores `codex|groq`; `yaco.voiceAutoFormat` stores the independent formatter choice, which is off by default. Chat has no control for it and uses the same choice. Codex is the first-choice default when available. If a persisted provider is unavailable before recording, the hook reconciles to the first available provider; a temporary formatter outage disables formatting for the current mount without erasing the persisted preference.
- **`open(ctx)`** — opens the tray idle (`composing`) for type/paste.
- **`record(ctx?)`** — computes `runId` and freezes the selected provider up front. Codex creates a take-scoped stream and passes its PCM sink into `startCaptureSession`; Groq passes no sink. The session resolves to `PERMISSION_GRANTED` **only if** the live phase is still `requesting_permission` with the same `runId` and the hook is mounted — otherwise both orphaned resources are released. Rejection → `PERMISSION_DENIED`, with the cause (no permission, no microphone, microphone not available). From `composing`/`error` it reuses the frozen target and appends.
- **`stop()` → take pipeline** — dispatches `STOP` (→ `transcribing`), drains PCM while finalizing the complete Blob, then releases capture resources. An empty/oversized blob → `NO_SPEECH` / `FAIL`; otherwise it is cached in `audioRef`. Codex first awaits the stream final: non-empty raw text skips HTTP batch, while unavailable/failed/timed-out/empty streaming calls `POST /transcribe` exactly once with the same Blob and frozen `provider=codex`. Groq calls batch directly. Only the accepted raw text can call `/format`, at most once, when the take-frozen Auto format choice is enabled. Formatter failure preserves raw text.
- **`retry()`** — re-runs `processTake` from the cached `audioRef` Blob (no re-record and no attempt to reconstruct a finished stream) with the provider the user currently selects in the error state. Automatic fallback never changes provider: streaming→batch stays within Codex, while switching to Groq remains explicit. Provider/formatter controls are locked during permission, recording, and transcription, then re-enabled on error. Without a cached Blob (no microphone, an oversized take) it records again, and the tray keeps its draft.

### Chat takes

A take with the surface `chat` has no tray. It ends in `idle` in every case, so the tray and the other mics are free at once.

- The text goes to `onChatText(sessionName, text)` one time. It is an event and not state, so a remount cannot insert it again.
- A failure is `failure: { target, message, retryable }` on the `idle` phase, until the next take, `retry()` or `discard()`. Only a failed transcription is retryable. A new run from `idle` drops the audio and `appendText` of the last one, so a tray gets nothing from an earlier run.
- `closeTray()` ends a run of the tray and leaves a chat take alone.

-> See: [../ui/chat-view.md](../ui/chat-view.md#dictation)

### Timeouts

- **`retry-after` honoring** — on a 429, `postTranscribe` reads the upstream `retry-after` header (`parseRetryAfterMs` handles seconds or HTTP-date), waits, and retries **once**. A wait of more than 10 s is not done. A second 429, a long wait or any non-OK answer is a failure with the `error` text of the server (`{ ok: false, message }`).
- **Timeouts** (`fetchWithTimeout`) — `/transcribe` aborts after 60 s, `/format` after 30 s, via `AbortController`.
- **Streaming bounds** — browser startup is 10 s from record start and final wait is 8 s after `finish`; the server/package enforce their own startup, idle, finish, and 4 MiB bounds. A bound firing selects the same-provider batch path rather than surfacing an intermediate tray error.

### Cleanup

Each take has an `AbortController`. `discard()` aborts it, which stops the microphone tracks also while the capture still starts up. A take that was canceled in the wait after a 429 does not send its audio again.

An unmount effect flips `mountedRef`, closes the active stream, and `release()`s the capture session; the `runId` guards drop every stale-run resolution.

Tested in `__tests__/{useVoice,codexVoiceStream,voiceCapture}` and
`tests/e2e/voice-streaming.spec.ts`: stream success skips batch; all stream
failure classes select one Codex batch call; stale finals stop; Retry reuses the
Blob; Auto format remains after raw text; browser protocol bounds and capture
cleanup hold. The opt-in browser case uses Chromium's real
`getUserMedia`/`MediaRecorder`/`AudioWorklet` path with a temporary audio source.

## usePushNavigation.ts

`usePushNavigation(openSession)` opens the session of a tapped push notification: from `/?project=…&session=…` at start (the parameters are then removed), or from the `open-session` message of the service worker. -> See: [Web Push](../ui/notifications.md#web-push)

## useSpeech.ts

Voice **output** (TTS) — the read-aloud half paired with `useVoice`'s input.
**Server-first**: POSTs the notice to [`/api/voice/speak`](../backend/routes.md#voice)
(Groq rewrite → edge-tts neural synth) and plays the returned mp3 through a reused
`<audio>`, falling back to the browser **Web Speech API** (`speechSynthesis`).

**Export**: `useSpeech()` → `{ supported, enabled, setEnabled, speak }`.
`speak(text, key)` no-ops unless `supported && enabled && text`.

Hook-specific contract (subsystem wiring + the three degradation tiers are owned by
[notifications.md](../ui/notifications.md#voice-read-back-tts)):

- `supported` is a **pure client audio check** (`typeof Audio`), not gated on
  `speechSynthesis` or `/status` — the neural path needs neither.
- `enabled` is persisted (`localStorage` `yaco.voiceReadback`, default off); read by
  `speak` through a **synchronous ref**, so a toggle-off silences read-back in the
  same tick (speak stays a stable callback).
- **Latest-wins** via a monotonic `speakIdRef` gating every post-`await` action (an
  `AbortError` never falls back); `setEnabled(false)`/unmount bump it so a re-enable
  can't resurrect an in-flight branch.
- `prime()` unlocks **both** audio paths in one gesture (silent-mp3 on the reused
  `<audio>` + a `volume:0` utterance), from the toggle tap or a one-shot
  `pointerdown` after a reload-restored `enabled`.
- The browser-fallback utterance sets `lang` by a CJK heuristic (`zh-CN` / `en-US`).

Tested in `__tests__/useSpeech.test.tsx` (stubbed `Audio`/`fetch`/`speechSynthesis`):
neural success, 502/network/play-reject → fallback, a stale request never falling
back over a newer speak, off→on no resurrection, dual prime, unmount preempt.

## useThrottledValue.ts / useDebouncedValue.ts

Render-only gates for an expensive derived view of a live value. Both take an optional
`resetKey` (the open file path) so a tab switch adopts the new value immediately with no
delay (never a stale cross-file frame); both leave the live value untouched.

- `useThrottledValue(value, ms, resetKey?)` — leading + trailing throttle (emits during a
  burst, ≤ once per `ms`). Feeds the editor **diff gutter** (`useWorkspaceDiff`, 120ms).
- `useDebouncedValue(value, ms, resetKey?)` — emits only after `ms` of quiet (zero emits
  mid-burst). Feeds the **markdown/HTML preview** (`WorkspaceEditorArea`, 180ms): the
  preview re-parses + re-lays-out the whole document, so it must not run mid-keystroke on
  a large file — it refreshes when typing pauses. -> See: [editor-and-preview.md](../ui/workspace/editor-and-preview.md#draft-as-single-source-of-truth).

## useIsMobile.ts

Device and viewport detection hooks.

**Exports**:
- `useIsMobile()` — returns `true` when the viewport is 768px wide or less, or is a landscape phone (500px high or less, with a coarse pointer). Uses `matchMedia` with change listener.
- `useIsTouch()` — returns `true` on touch-capable devices via `(pointer: coarse)` media query. Used to conditionally remove `user-select: none` on touch devices.

## useKeyboardViewport.ts

Sets `--kb-viewport` CSS variable on `<html>` when the virtual keyboard is detected. `#root` uses `var(--kb-viewport, 100dvh)`. Also sets `--kb-safe-bottom` to `0px` when keyboard is open (TerminalKeyBar uses this to drop home indicator padding). Scoped to the **terminal**: `apply()` only overrides `#root` when the focused element is inside `[data-terminal-surface]` (`isTerminalContext()`), otherwise it clears and lets the browser handle the keyboard natively — other inputs don't need the shrink and forcing it leaves a blank band above the keyboard. Includes an iOS PWA tap-based estimation fallback (xterm's offscreen textarea delays the Visual Viewport) and a module-level cache for keyboard height per orientation.

**Export**: `useKeyboardViewport()` — called once in `App.tsx`.

-> See: [mobile.md](../ui/mobile.md#virtual-keyboard) for full behavior spec

## useTaskGraph.ts

Fetches all task worksets via the task API and builds the graph model. The server returns active, backlog, and archive tasks; workset filtering happens client-side.

**Export**: `useTaskGraph(project)` → `{ status, graph, error, warnings, refresh }`

Behavior:
- Fetches via `GET /api/tasks/:project`
- SSE `tasks` channel triggers automatic refresh when task files change (dedicated channel, not the broad `filetree` — so unrelated file writes don't refetch the task payload)
- Returns `TaskGraphModel` (normalized tasks, computed layout, search index)
- A failed refresh keeps the graph with `status: 'ready'` and gives the `error`

## useTaskGraphInteraction.ts

Owns the single-workspace UI state for the Tasks graph (filters, search,
collapse, tooltip; `TaskScreen` has the selection) and is the home of the workspace state model.

**Export**: `useTaskGraphInteraction(project, graph, isMobile, selection, setSelection)` →
`{ layout, filters, searchQuery, collapsedTaskIds, highlight, ... handlers }`

State model:
- `layout: 'stacked' | 'gantt'` — both ship. Stacked is the daily-scan view; Gantt is the execution-flow / critical-path Pseudo-Gantt (only in a viewport of 768 px or more).
- `filters: { states: Set<TaskState>; worksets: Set<Workset> }` — defaults: all states, worksets `{active, backlog}` (archive hidden until enabled).
- `searchQuery`, `collapsedTaskIds`.

Persistence:
- Persisted under `yaco-task-workspace:${project}` as `{ layout, worksets, states, collapsedTaskIds, ganttLeftWidth }`.
- On load, an unknown/stale layout falls back to `stacked`; invalid/empty worksets/states fall back to defaults. `TaskGraphScreen` additionally uses `stacked` below 768 px.

Notes:
- The workset filter is applied to the rendered set in `TaskGraphScreen` (tasks whose workset is disabled are dropped before `computeDisplayLayout`).
- Selection clearing for hidden tasks lives in `TaskGraphScreen`: when a filter removes the selection from `displayLayout.nodes`, or the task is gone from the graph, it calls `onSelectTask(null)`. A collapse of a group selects that group; "Collapse all" selects the parent, and clears the selection when the parent is hidden too. An update of the tasks that hides the task keeps the selection only while its panel is open.
