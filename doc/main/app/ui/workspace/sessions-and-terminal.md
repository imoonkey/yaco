# Sessions and Terminal

Session list, terminal emulation, attach/detach, clipboard, and touch scrolling.

## Owns

- Session list behavior and actions
- Terminal rendering and connection lifecycle
- Clipboard bridge and copy behavior
- Terminal touch scrolling

## Does Not Own

- The chat view of an agent session, and the toggle to it (see [../chat-view.md](../chat-view.md))
- Attention / idle-edge detection pipeline (see [../notifications.md](../notifications.md))
- Session API endpoints (see [../../backend/routes.md](../../backend/routes.md))
- Mobile pane switching (see [../mobile.md](../mobile.md))

## Related Code

`ui/src/workspace/WorkspaceProvider.tsx` (session commands + reconcile), `ui/src/workspace/panels/SessionsPanel.tsx`, `ui/src/workspace/panels/TerminalPanel.tsx`, `ui/src/workspace/WorkspaceSessionList.tsx`, `ui/src/workspace/SessionSearchBox.tsx`, `ui/src/workspace/SearchHighlightedText.tsx`, `ui/src/workspace/useWorkspaceSessionSection.tsx`, `ui/src/workspace/useWorkspaceSessions.ts`, `ui/src/workspace/sessionLineage.ts`, `ui/src/workspace/sessionSearch.ts`, `ui/src/components/Terminal.tsx`, `ui/src/components/SessionIcons.tsx`

## Terminal Tabs

A terminal is a **tab** in a working-area group, bound to one session — terminal tabs and editor tabs share each group's strip. Each `TerminalPanel` is a single-tab body: it reads its `instanceId` and renders `terminalBindings[instanceId]`; an empty binding shows the "Select a session to attach" placeholder. Terminals carry **one PTY per session** (the 1-per-session invariant). -> See: [../../frontend/state.md](../../frontend/state.md#workspace-hot-state--one-reducer-the-group-model).

- **A row (`openRow`)**: a click, "Open beside" or a session key goes to the session of the row by its start time, and then to one of the two below. -> See: [Last known lists](../../frontend/state.md#last-known-lists)
- **Session click (`clickSession`)** — flat focus-or-create (`resolveSessionClick`): if the session is already shown in some terminal tab, focus it (no duplicate PTY) — and **promote it to pinned** if it was the group's preview; else create a **new PREVIEW terminal tab** in the target group, or, while a document has the focus there, in the last used other group with a session (`sessionGroup`, the counterpart of `linkGroup`), **bound on create** (the atomic `OPEN_BOUND_TERMINAL_TAB`). A terminal tab behaves like a file tab: a session click opens a **preview** (italic), and a re-click — or interacting with the terminal (not a modifier key alone) — **pins** it. At most one preview per group across editor + terminal: a new preview replaces the current clean preview. It never rebinds an existing terminal. Reveals the terminal column/dock.
- **Open beside (`openBeside`)** — right-click / long-press a session row and choose **Open beside**: focus the terminal tab already showing it (1-per-session guard), else split an **empty** (non-seeding) group and create a bound, **pinned** terminal tab in it.
- **Equal sizes** (`evenCenterGroups`): after a group comes, goes or moves, the groups of the working area in one row or column get equal sizes. Not when the user dragged a divider in that row or column: then a new group takes half of the one it comes from.
- **Split / close.** A group's tab bar has direct **split right** and **split down** icons; the full Split Up/Down/Left/Right menu is available by right-click / long-press on those icons, the tab-bar empty area, or a tab title. The split **seeds** the new group from the source's active tab — if a terminal tab is active it is **moved** into the new group (the same instance + binding, no new PTY; the source group's active falls to a neighbour or empties). A terminal tab closes via its `×` (`closePane`/`closeGroupTab`); the session keeps running (it is not killed). No desktop mic on the terminal — voice is the single global control in the top bar (-> [../app-shell.md](../app-shell.md#global-voice-control)). `terminalSend` (voice) is consumed iff its `instanceId` matches; mousedown focuses + pins the tab.
- **Session reconcile (per-session miss-count).** Each poll, every *bound* session absent from the live handles increments a miss counter; at **2 misses** the provider closes the terminal tab(s) bound to it (the session goes to History — no tombstone). The first miss asks again after 3 s and does not wait for the next poll. A persisted binding is pre-seeded at miss-count 1 (previously-seen), so a session that died between reloads is dropped on the first poll that confirms it absent. **Rename** rebinds *every* terminal tab bound to the old name (the binding outlives the name, so reconcile does not mistake a rename for a death). A rename in another window or by the CLI is found in the next poll by the start time `createdAt` (`findRenames`), also one from before a reload: the start times of the last poll are in localStorage (`yaco-session-ids-by-project`). The `sessionId` does not count: it changes with a `/clear` or a move to the daemon, and a new session can continue an old conversation. The chat draft moves with the name (`renameChatSessions`): each window moves what it holds, and the first one that finds the rename moves what is stored. If the new name has a draft already, the two are joined. The server moves the pin, by the `sessionId` (`AttentionEngine.movePins`). A new session with the old name gets neither, if a window of this browser saw the rename before the draft of the new one was written.
- **Unread / mark-read.** The visibility report has the session of the **active** terminal, and whether that terminal is on screen (its tab is in a group that is not under a hidden subtree on desktop; the terminal pane is active on mobile). With two tiled terminals, only the active one is marked read.

A derived single `activeSession` (= the active terminal's binding) feeds the keyboard shortcuts, the session label and the visibility report.

## Session List

On desktop, in the right sidebar. On mobile, in the Browse pane directly below Projects. The session UI is one panel (`SessionsPanel`), which both layout renderers show through `PanelHost`.

The row active highlight follows what the user can actually see: desktop highlights every session bound to an open terminal tab because multiple terminal tabs can be visible/tiled; mobile highlights only `activeSession`, the one bound to the terminal instance currently projected on the Terminal pane. Other bound terminal tabs remain in the layout model and can be focused later, but they do not read as visible in the mobile Sessions list.

### Display

Each session row shows:
- A chevron, only for a session with visible children: it folds the subtree.
- The state mark (`StateMark`), a shape and a color: an orange disk is `blocked`, a red cross `crashed`, two orange bars a stop at the usage limit, an open cyan ring `processing` (yellow: `starting`), a yellow check mark is a result that the user has not read ("Your turn"), a thin ring is quiet.
- The name on one line, bold while the session waits. A long one is cut, and the tooltip has it. While the name is one that yaco made (`claude-noble-smooth-cipher-f14837`, `isNameMade` of the CLI, by its word lists), the summary has this place, and the name comes after it (`taskAsName`). The tab and the title on a phone do the same, also while they wait after a crash. The bell, the notices and the next-up pill have the task too. A name that somebody gave stays first.
- What it says: the reason of a wait ("Needs approval", or in gray "Asked its parent" while [the parent has the request](../notifications.md#a-permission-request-of-a-child), "Has a question", "Needs trust review", "Needs you", "Crashed (exit N)") with the `notice` of the agent, or the notice of an unread result. Else the summary: the first *meaningful* user message of the log.
- At the right: a pin when it is pinned, a folder when the session is in a worktree, the provider, and the time in this state. The name of the worktree is before the folder, unless the name of the session has it; it is cut at about 14 characters, and the tooltip has it. In a narrow line it gets shorter before the name of the session does, down to nothing. A search hit in it is at its start.
- Pin and kill take the place of these on hover, and when the Tab key reaches them. They are transparent and not absent. A touch has them in the menu of a long press.

**Name and summary are on one line, in each group.** A second line is always for the user: a permission, a question, a crash, the last answer of "Your turn", or the question of a child below a folded parent. A long question has a third line (`PlacedRow.lines`). The layout gives it, not the live state.

**Optimistic placeholder.** Clicking a New-session button inserts a placeholder row instantly (before the server returns the real handle), keyed by a synthetic `__starting__:<provider>:<n>` name so the list never sits empty during the ~1-3s CLI cold-start. The row shows a friendly **"Starting…"** label (not the raw synthetic id) and suppresses kill/rename/pin actions. It reconciles into the real session row once the handle lands, or ages out (TTL) if the start never materializes. Placeholders are detected by the name prefix, not status, so a *real* server session reporting `starting` with a proper name still renders normally. Because the sessions-dir watcher can surface the real session in the list *before* the start POST resolves with the handle (so it can't yet be matched by name), a still-nameless placeholder is also retired when a session **newly appears for the same provider** — identity-free correlation that prevents a brief "placeholder + real row" duplicate (provider-coarse by necessity; baselined off a real non-null snapshot, reset across project switches). -> See: `useWorkspaceSessions.ts` (`STARTING_SESSION_PREFIX`, `pendingStarts`, `seenSessions`).

**Keys after the click.** Until the input of the new session is on the page (0.3 to 3 s), a hidden field has the focus and takes the keys (`lib/earlyTyping.ts`): else the button keeps the focus, the words are lost, and each space starts one more session. The terminal or the composer takes the text over. A failed start, no input after 10 s, or a terminal that comes after the hold offers it with a Copy button. While an IME composes, the field keeps the focus, and the text goes over at the end of the composition. Not on a touch screen, but for an [answer to a question](../../../cli/asks.md#an-answer-in-own-words). The draft of a shown session that ends is offered in the same way.

### Ordering

`placeSessions` (`sessionGroups.ts`) puts each subtree in the group of its most urgent member. The groups follow the attention feed, so the list and the bell say the same (-> See: [../notifications.md](../notifications.md)):
1. **Pinned**: the root is pinned. Drag to reorder.
2. **Needs you**: a member is in "Needs you" of the bell. The oldest wait is first.
3. **Your turn**: a member is in "Your turn" of the bell. The oldest wait is first.
4. **Working**: a member works, or is blocked without a row in the bell (dismissed, or left to its lead).
5. **Quiet**: the rest. A click on this header folds it, for each project; a search shows it.

The number at a group is the number of its sessions in the bell, in color, or else of all its sessions. The colored numbers add up to the badge of the project, without its task rows. The keys that go through the sessions use the same order.

**No row moves below the pointer** (`useHeldRows`). While the pointer moves or scrolls on the list, and for 3 s after that, each row keeps its order, group and height, and only its content changes. A session that ends leaves an empty place, a new one goes below all groups (no number counts it until then), and a renamed one keeps its place and its fold. A touch holds the rows until 350 ms after the finger leaves, because its click comes later. A pointer that only rests there holds nothing, or the groups would be wrong while the user reads and types elsewhere. A pin or a reorder that the user makes in this list, and the text of the search, show at once; a pin from another device waits.

`blocked` counts toward the per-project active session count (`computeProjectSessionCounts` in `server/src/lib/session-counts.ts`, which the project list reads from `GET /api/sessions/counts`).

The server stores the pins and their order for each project (`/api/ui-state/pinned-sessions`), so all clients show the same pins, also after a reload.
The groups are rendered as one keyed row list, so local row state such as
an inline rename draft survives refreshes that move a session between
`starting`/processing/blocked and idle.

**Parent/child lineage.** Within this ordering, the live list renders agent spawn lineage as indentation, derived from each session's `parentSession` handle (no `childSessions` is persisted or required). `sessionLineage.ts` is the pure, tested core:
- `buildSessionLineage(sessions)` flattens the ordered list into `{ session, depth, hasChildren }` rows — each parent immediately followed by its visible descendants, depth-first, preserving input order for roots and siblings. A session is a **root** when it has no `parentSession`, its parent is not in the visible list, or it self-references. Cycles are broken with a visited set; a session reachable only through a cycle is rendered as a root, so nothing loops or drops.
- A child that runs in another project is in both lists: below its parent, and at home. Below its parent it has the name of its project and a folder icon at the right, in front of the worktree mark, which then has no name. In a narrow line this name gets shorter as that of a worktree does. Its wait, badge and read state are those of its own project (`session.project`), and the numbers of the groups do not count it. Links to files in its chat and "Continue in" are only at home. When its parent ends, it leaves the list of the parent, and its terminal there closes; the session goes on.
- `filterCollapsedRows(rows, collapsed)` — **collapse/expand**. The chevron of a parent adds/removes its name in a `collapsedSessions` set (`useWorkspaceSessionSection`); this pure helper then drops that subtree's descendants while keeping the collapsed parent visible (one depth-threshold sweep, since a subtree is contiguous and depth-first). The groups come from the full lineage *before* filtering, so a fold never moves a parent. A folded parent has the badge of its subtree, and names the hidden child that asks: one in the bell first, then the oldest. The set persists per project in `localStorage['yaco-sessions:<project>']` (`{ collapsedSessions: string[], quietFolded: boolean }`), pruned on save to names still present so dead sessions don't accumulate.

Indentation is `paddingLeft = 4 + depth*14` px on the row, with one dashed vertical guide line per ancestor level (`var(--sol-muted)` @ 0.6 opacity) drawn in the indent gutter so the parent→child relationship reads at a glance, mirroring the task-graph tree connectors. Renaming a parent does not rewrite a live child's `parentSession` here — that reference rewrite is owned by the CLI `yaco agent rename` path, not the UI. → See: `doc/main/cli/lifecycle.md` (rename).

### Summary Resolution

Server resolves summaries on `GET /api/sessions`, but not by reading provider homes:
1. Read the fast session list from `${YACO_HOME:-~/.yaco}/sessions/*.json` state files (`sessionId`, `sessionPath`, `provider`).
2. Serve summaries from an in-process cache keyed by `(provider, sessionId, sessionPath)`. The misses — from however many projects — are one `readSessionSummaries` call carrying exactly those sessions, run in this process through `yaco-cli/core/agent/summaries`; sentinel `pending:awaiting-first-prompt` ids are never resolved.
3. The CLI owns all provider-native reconstruction, in the same function `yaco agent summaries` runs. A summary is the **first meaningful** user message, not the literal first JSONL entry: harness `<system-reminder>` blocks and command stdout are dropped, slash commands are restored to `/name args`, and session-management commands (`/rename`, `/clear`, `/compact`) plus handle echoes are skipped. Claude scans its project JSONL; Codex prefers `state_5.sqlite` `first_user_message` over the `title` column (Codex auto-renames the title to the YACO handle on every start, so the title is a name echo), with a rollout-file fallback. app/server never opens `~/.claude` or `~/.codex` itself. → See: `doc/main/cli/providers.md#session-summaries`.

> Summaries are cached in-process by `(provider, sessionId, sessionPath)` and only re-resolve on a `processing → idle` transition or session mutation. The read is a library call now, so a stale label survives a CLI rebuild *and* a CLI edit — restart the server (it runs under `tsx watch`, so touching `app/server/src/**` triggers a reload).

Full summary strings are returned; the UI cuts them.

→ See: `server/src/lib/session-summary.ts`

### History Tab

`/resume` in Chat opens it (`showHistory`), on a phone in the Browse pane.

The History tab calls `GET /api/sessions/history?project=<name>` and renders the list returned by the server. The server gets rows from `yaco-cli`'s `readProjectHistory`, called in its own process, which returns a windowed object `{rows, returned, truncated, oldestUpdatedAt}` (sorting, the default 200-row `--limit` and the per-provider cap are CLI-owned). A row belongs to the project when its cwd is the project path **or below it** — the same subtree rule the Live tab applies — so an agent that ran in `<project>/.yaco/worktrees/<slug>` stays in the list once it is only history, and its `gitBranch` (`task/<slug>`) is what identifies it. -> See: [../../../cli/read-path.md](../../../cli/read-path.md#a-project-is-a-subtree). `getHistory` maps the CLI shape to the UI shape (`sessionId` → `id`, `updatedAt` → `modified`), tagging `liveSessionName` by matching CLI `sessionId` against the live YACO session list. Provider-native reads and timestamp logic (Claude embedded JSONL timestamps, Codex thread timestamps) live in the CLI provider adapters. The row meta line shows `gitBranch` only when it is not the default branch (`main`/`master`), and a compact `· N tok` (the row's `tokens`, last-turn total token count, via `formatTokens`) when present. → See: `doc/main/cli/providers.md`.

A resume goes on in the registered worktree that holds the `cwd` of the last turn, else in the project root. When that `cwd` is gone, as after a merge, the page says so.

### Search

The Sessions header has a local search button. Clicking it reveals one search box shared by the Live and History tabs; hiding the search box clears the query so the hidden state never filters rows. While the search box is open, switching tabs keeps the text so the same phrase can be reused. The search box is rendered above the scrollable list as a fixed sibling, matching the Explorer full-text search shape: controls stay put while only results scroll.

Plain terms use case-insensitive substring matching with AND semantics across whitespace-separated terms; this intentionally does not use fuzzy matching because long summaries create noisy matches. A term containing `*` or `?` is treated as a wildcard (`*` = zero or more non-space characters, `?` = one non-space character). A whole query written as `/pattern/flags` or `re:pattern` is treated as a regular expression. Invalid regular expressions fail closed with no matches rather than throwing in the UI.

- Live search filters the already-loaded session rows by name, provider, status, project, summary, worktree, and lineage metadata. Lineage grouping then runs over the filtered visible set, so a child whose parent is filtered out renders as a root through the normal lineage fallback.
- History search filters the already-loaded history rows by title, summary, provider, id, branch, and live-session handle. Timestamps and token counts are intentionally excluded from matching because they create noisy hits for handle-like queries such as `live-7`. Sorting and the default 200-row `--limit` remain CLI/server-owned.
- Matched characters are highlighted inside visible fields. If a visible field such as summary, worktree, title, branch, or id needs a shortened match context, that context replaces the field in place. A labeled one-line snippet is reserved for matched fields that are not otherwise rendered inline, such as provider, status, project, parent, or live-session handle.

### Actions

| Action | Trigger | Behavior |
|--------|---------|----------|
| Start Claude | Click Claude button | `POST /api/sessions/start { provider: 'claude' }` |
| Start Codex | Click Codex button | `POST /api/sessions/start { provider: 'codex' }` |
| Start Shell | Click Shell button | `POST /api/sessions/start { provider: 'shell' }` |
| Select session | Click session row | `clickSession` — focus the terminal tab already showing it, else create a new terminal tab bound on create (flat focus-or-create; never rebinds) |
| Show changes | Right-click / long-press → "Show changes" | `showChangesOf` — what was done in the checkout of the session. -> See: [explorer-and-changes.md](explorer-and-changes.md#what-an-agent-changed) |
| Open beside | Right-click / long-press → "Open beside" | `openBeside` — focus if shown, else split an empty group and create a bound terminal tab in it (1-per-session) |
| Continue in Claude / Codex | Right-click / long-press an agent row → "Continue in …"; the one of the same provider says "(fresh context)" | `POST /api/sessions/:handle/continue { provider }`. A new session starts in the folder of the old one, with a prompt that names the old transcript and quotes its last prompt and answer. The old session is only read. The new one shows a "Starting…" row and opens as any new session; a failed start shows a toast |
| Kill session | Kill button of the row (hover or Tab), or "Kill" in the menu of a long press; a touch device asks first | `POST /api/sessions/:handle/close`; the row is **hidden optimistically on click** (the endpoint blocks on a ~1.4s cold `yaco agent kill` spawn), then dropped for real once the session leaves the live list — a failed kill un-hides it, a TTL bounds any stuck/reused name. Its terminal pane(s) close via the reconcile when the session leaves the live set |
| Rename session | Right-click → Rename (inline edit) | `POST /api/sessions/:handle/rename { name }`; the CLI renames state/tmux immediately and input-gates provider-native `/rename` so it never merges into a user's draft |
| Reorder session | Drag pinned session row vertically | Reorders within the pinned section; the server stores the order |
| Refresh sessions | Click refresh in the Sessions header | Live tab re-fetches `GET /api/sessions?project=<name>`; History tab re-fetches `GET /api/sessions/history?project=<name>`. The refresh icon is the far-right header action and spins until the request settles. |

### Session Scoping

- Workspace shows only sessions for the current project (`?project=<name>` filter)
- Claude/Codex sessions are resolved from the yaco agent runtime
- Shell sessions are Workflow-managed tmux sessions named `shell-1`, `shell-2`, etc. Ownership state lives in `${YACO_HOME:-~/.yaco}/shell-sessions/`, so server restart does not drop the shell.

## Terminal

xterm.js 6 terminal emulator with Solarized Light theme. On touch devices, renders a `TerminalKeyBar` below the xterm container for special key input.

### Mobile Key Bar

On touch devices (`useIsTouch()`), Terminal wraps its output in a flex column and renders `TerminalKeyBar` as a sibling below xterm. The key bar provides:

- **Paste/type input**: the compose launcher opens the shared `ComposeTray` (type, paste, or record → Insert). It bypasses the paste of xterm.js, which fails on mobile (hidden textarea at z-index:-5).
- **Modifier keys** (sticky toggles, all in secondary row): Ctrl, ⇧/Shift, and ⌘/Meta — tap to activate (blue highlight), next keypress applies the modifier and auto-clears. Ctrl+letter sends control character (e.g., Ctrl+C = `\x03`). Shift+arrow sends shifted escape sequence (e.g., `\x1b[1;2A`). Shift+Tab sends `\x1b[Z`. Meta+key sends ESC prefix (`\x1b` + char). Certain Meta combos are intercepted as workspace shortcuts instead: Meta+P → quick-open search, Meta+B → toggle sidebar (dispatches synthetic `KeyboardEvent` with `metaKey: true`). Modifier state is managed by Terminal and shared with `onData` interception so modifiers apply to both key bar buttons and virtual keyboard input. Modifiers use `onPointerDown` (not `onClick`) to work around iOS Safari's touch-to-click suppression caused by the parent's `onMouseDown={preventDefault}`.
- **Primary row** (always visible): Esc, Tab, PgU, PgD, ↵, ←, ↓, ↑, →, compose launcher (SquarePen icon), copy (Copy icon), ··· (expand toggle)
- **Secondary row** (expandable): Ctrl, ⇧, ⌘, ^C, ^D, ^B, ^O, ^A, ^E, ^U, ^K, ^W

All buttons use `flex-1` for adaptive full-width layout. All buttons send escape sequences via the same WebSocket `{ type: 'input', data }` channel. Arrow keys and PgUp/PgDn support hold-to-repeat (400ms initial delay, 80ms interval). Arrows resolve dynamically via `xterm.modes.applicationCursorKeysMode` (CSI `\x1b[` for normal mode, SS3 `\x1bO` for application mode, e.g. vim). The ··· button toggles the secondary row with a max-height CSS transition. Buttons include ARIA labels, `role="toolbar"`, and a click fallback for assistive technology.

-> See: `ui/src/components/TerminalKeyBar.tsx`

### IME Input Workaround

xterm v6 can silently drop characters from Chinese/CJK IME input — its `CompositionHelper` may fail to extract committed text from the hidden textarea. Terminal.tsx adds capture-phase `keydown` + `input` listeners on the terminal container (all platforms) that detect unprocessed `insertText` events and send them directly via WebSocket. A `keydown` listener tracks whether the key had a real keyCode (not IME 229) to skip the fallback for chars xterm already handled. Uses `setTimeout(0)` (not `queueMicrotask`) so the check runs after xterm's own composition timeout, avoiding double-send.

### Session Attachment

Terminal mounts immediately when its `instanceId` has a non-empty binding (`terminalBindings[instanceId]`) — no longer gated by the sessions API poll. This eliminates the blank-screen delay on mobile when creating a new session.

The start of a session answers when tmux has its pane, and the page shows the terminal then, while the login shell still prepares the provider. `GET /api/sessions/:handle/started` answers `{ takesInput: true }` when the input box of the provider is on the screen, `false` when a dialog waits for the user, or the error of the start, which the page shows. Until that answer, for 8 s at most, the terminal of the page that started the session keeps the input (`startInput` is `held`). Claude drops what comes while its trust dialog is there. With `true` the terminal sends all of it. Else (`returned`) it sends none, because a held Enter could answer a dialog: a message offers the text to copy, and new keys go to the session. When keys were held, the hold ends only after a pause of 1 s in the typing, 5 s at most, so that the rest of a sentence does not reach the dialog. Held text stays over a lost socket; a rename, a closed tab or the chat view gives it back in the same way. The answers of xterm to tmux go out at once, and mouse reports are dropped.

Auto-close: the provider keeps a **per-session miss-count map**. Each poll, every bound session absent from the live handles increments its count; at **2 consecutive misses** the bound terminal tab(s) close (the session goes to History). A single transient miss (e.g., a race between state-file write and API read) is tolerated. A persisted binding is pre-seeded at miss-count 1, so a session that died between reloads is dropped on the first confirming poll. Explicitly killed sessions close their tab the same way (they leave the live set). -> See: [Terminal Tabs](#terminal-tabs).

### Keep-alive across a tab switch

A group does **not** unmount a terminal when you switch tabs. `PanelGroup` keeps the
recently visited terminal tabs mounted (MRU, capped at 6 bodies per group) and renders the
inactive ones `invisible` + `inert`; only the active one carries `data-instance-id` /
`data-panel-leaf` / the focus markers, so exactly one leaf per group stays resolvable.
A hidden one is moved out of the viewport: xterm still parses its output, but draws nothing.

WebGL (`lib/terminalWebgl.ts`) draws the terminal on screen. A hidden one gives its context back. When WebGL does not start, or the browser takes the context away, xterm draws with the DOM until the terminal is shown again. A touch device always uses the DOM. WebGL makes a cell a whole number of device pixels wide, so the number of columns differs a little between the two. e2e tests read the text with `terminalText` (the buffer), because WebGL leaves no text in the page.
Editors still mount only when active — their content lives in the shared per-path buffer,
so remounting one is free, while remounting a terminal means a fresh wss handshake plus a
tmux attach (~1s on a remote browser). Desktop only by construction: mobile renders through
`MobilePanelProjection`, which never mounts `PanelGroup`.

A terminal whose tab went stays attached too, for five minutes and within the same limit
(`groupBodies`): a click on a session replaces the preview tab, and the way back then needs no
new connection. The body has the session as its key, so that a new tab takes over the same
xterm and socket. Such a parked terminal ends when it disconnects, when its session ends, when another session has its name, when
the session has a tab in another group, and in the chat view.

Two rules keep an off-screen terminal harmless, both driven by its `visible` flag
(`PanelInstance` publishes that of the pane):

- **It cannot take input.** The terminal gives up the focus in the commit that hides it, and
  `inert` keeps the focus out after that. `inert` alone is too late: Chromium removes the
  focus from an inert element only at a later rendering update, and delivers `keydown` to it
  until then.
- **It cannot size its PTY.** Attaching or resizing applies `tmux resize-window`, which
  would resize the window under another device viewing the same session. A hidden pane
  refits locally (so it is correctly sized the moment it is shown) but sends no resize, and
  `createWs` — the single socket-creation funnel — refuses to attach a hidden pane at all
  (mount, effect re-run, wake, or a backoff armed before the hide). The visible edge takes
  focus, sends the size the pane reached while hidden, and re-attaches at once if the socket
  dropped. It does not take the focus from another terminal pane that has it, nor from a
  dialog. If another panel has the workspace focus, or if the session of the tab before it
  ended (`focusedPane.passive`), it also leaves the focus in an input that the user types in. On a phone the next terminal comes into the same input, which loses the focus then, so that the rest of the text does not go to another session.
  A terminal that is already on screen takes the focus by the same rules when its pane gets
  the workspace focus, for example after the close of an empty group or of another terminal. Not on a touch screen, because
  that would open the keyboard.

`TerminalPanel` uses the same rules for the terminal behind a chat on desktop. A hidden pane
mounts its terminal when it is first shown. -> See: [../chat-view.md](../chat-view.md#view-setting)

### Connection Lifecycle

The terminal component splits into two effects:

**Effect 1 — xterm lifecycle** (deps: `[containerReady]`): creates xterm instance, addons, input handlers, resize/theme observers. Lives for the component's mount lifetime.

**Effect 2 — WebSocket lifecycle** (deps: `[sessionName, containerReady, projectName]`): manages the WebSocket connection with automatic reconnection.

1. Session selected → WebSocket opened to `/ws/terminal/:name?cols=N&rows=N&project=<projectName>`
2. On first connect for a session, client sends RIS (`\ec`) + DECTCEM show (`\e[?25h`) to clear stale screen content and reset terminal modes. The explicit cursor-show is needed because xterm.js RIS doesn't reset `isCursorHidden`.
3. Server attaches a temporary node-pty client to the tmux session. Shell and agent scrollback is tmux-managed; the server no longer keeps a separate shell buffer.
4. PTY output streamed to terminal via WebSocket
5. User input sent to PTY via WebSocket (with modifier key application if active). External text insertion, including voice Insert into a terminal, sends `{ type: 'text-paste', data }`; the server validates the payload, loads it into a tmux buffer, and runs `paste-buffer -p` against the target pane without sending Enter. If tmux paste fails, Workflow falls back to the older raw input path so drafts are not silently lost. Until the first output of the server proves the attach, inserted text and a pasted image wait, also across a refused attach. All input goes out in the order in which it came. Keys wait for 2 s at most while a socket connects; in a longer outage they are dropped. Keys that wait for the check of an open socket (item 10) are all sent when it answers. The server types keys after a paste that came before them.
6. Resize events sent as `{ type: 'resize', cols, rows }`. A terminal that is shown again adds `claim: true`: the server then signals its tmux client also when the size is the same, so that the window comes back from another device. A terminal that is hidden sends `{ type: 'hidden' }`: the server gives its tmux client the flag `ignore-size`, so another device on the session has its own size at once. With two or more other visible terminals the size stays until one of them is used. `claim` removes the flag
7. Server sends ping every 30s; dead connections (no pong) are terminated to release PTY FDs
8. On PTY exit with the session gone (`/exit`): server sends close code **4001** → no reconnect, and the pane closes. **After a crash it stays:** `GET /api/sessions/lost` tells that not the session ended, but its tmux server or the machine. A pane whose session leaves the list asks the same. When a session with the same name comes back (the user or a tool resumes it), the terminal attaches again, and the draft is still there. The pane closes when it does not come back in an hour after the start of the new tmux server; while no tmux server runs, it stays. After a detach alone (**4004**) it attaches again
9. On server PTY pressure: close code **4002** → client uses a slower 5s→60s backoff and shows `[Server overloaded — retrying...]`
10. On connection loss (sleep/wake, network blip): close code 1006 → auto-reconnect: at once, then with exponential backoff (1s → 15s, with jitter). At most 5 attempts in a row can open and drop again; attempts that no server answers have no limit, so a server that is down closes no tab. Shows `[Reconnecting...]` in terminal. Fail counter resets after 5s of stable connection. While the page is hidden there is no retry. When it is shown again (tab switch, wake from sleep), a closed socket is replaced at once with all retries available, and an open one gets a `resize`, which the server answers with an empty message. The answer to an earlier `resize` does not count. With no answer and no output for four times the first answer of this socket (1 s at least, 5 s at most) it is dead and is replaced. Input waits for the next message, by the rules of item 5. A pane that was hidden is checked in the same way when it is shown.
11. After these 5 attempts: shows `[Disconnected]`, calls `onDisconnect` → parent detaches session

### Two Backend Types

| Type | PTY Source | Persistent? | Scrollback |
|------|-----------|-------------|------------|
| Claude/Codex | `tmux attach-session` via node-pty | Yes (tmux survives detach) | tmux-managed |
| Shell | `tmux attach-session` via node-pty | Yes (tmux survives detach and server restart) | tmux-managed |

Shell sessions are regular tmux sessions owned by Workflow state files. Detaching the browser terminal destroys only the attach client; the shell keeps running in tmux until the user explicitly kills it from the UI or exits the shell. Workflow enables tmux `mouse on`, `status off`, and `window-size latest` for managed shell sessions at creation and before attach, so wheel scrolling uses tmux copy-mode/history rather than shell readline history, the bottom status bar is hidden, and the window tracks the most-recently-active client (each device sees content fit to its own screen). On every attach, the server also runs `tmux resize-window` to explicitly set the window to the attaching client's size — `window-size latest` alone can leave the window clamped to a previous smaller client when a fresh attach is not yet counted as "active". The shell is launched as `bash -li` (login + interactive) — same form as macOS Terminal.app's default — so `/etc/profile`, `~/.profile`, and `~/.bashrc` all run and the user gets SSH_AUTH_SOCK (via keychain), full PATH (cargo, nvm, etc.), and other interactive-shell env. The shell command is wrapped to `unset` `npm_(config|lifecycle|package)_*` vars (which `npm run` leaks into the tmux server's cached env, causing nvm to refuse to initialize). Agent sessions get the same `bash -lic 'exec ...'` treatment via `cli/scripts/agent-wrapper.sh` (installed at `${YACO_HOME}/agent-wrapper.sh` by `yaco agent hooks install`), and the yaco agent runtime additionally creates its tmux sessions with `-x 333 -y 100` and `window-size latest` so agent sessions get the same per-client fit. When a shell exits from inside the terminal, the server reconciles the attach PTY exit against `tmux has-session`, removes the Workflow shell state if the tmux session is confirmed gone, and emits a `sessions` refresh. A server restart drops WebSocket attach clients but does not kill the shell.

Before the server creates a tmux shell or starts a new yaco agent child process, it repairs the child SSH environment (`SSH_AUTH_SOCK`) and, on macOS, can preload identities from the Apple keychain. This avoids per-project "open a terminal and run one manual git command first" warm-up when repos use SSH remotes.

### Session Name Resolution

`attachSession()` reads the global `${YACO_HOME:-~/.yaco}/sessions/<handle>.json` state file and attaches directly to that tmux session name, because `handle` now is the tmux session name. If the state file is missing, it falls back to the requested `handle`.

## Detach vs Kill

| Action | Shortcut | Effect |
|--------|----------|--------|
| Close pane | `Cmd+W` (terminal focused) or header × | `closePane(id)` — closes the WebSocket and removes the pane; the session keeps running |
| Kill | Kill button on session row | `POST /api/sessions/:handle/close`, session terminated; the row hides optimistically on click (-> [Actions](#actions)), bound terminal pane(s) close via the reconcile |

## Clipboard

### OSC Color Reports

The terminal WebSocket sends the resolved xterm palette (`fg`, `bg`, `cursor`) in the attach URL. For Codex sessions, app/server consumes OSC 10/11/12 pure color report queries (`?` / `?;?`) at the PTY bridge and writes matching OSC RGB replies directly back to the tmux attach client, so Codex's crossterm probe does not depend on browser `onData` timing during focus changes, attach cycles, or redraws. Claude and shell sessions still rely on the browser-side OSC handlers to suppress pure query replays before xterm.js emits automatic responses through `onData`; this preserves the replay guard against old color queries injecting `ESC]10;rgb...ST` / `ESC]11;rgb...ST` text into panes that do not need the probe. Normal color setter sequences are always passed through. A theme change sends the new palette in a `terminal-theme` message, and tmux 3.6 or later then asks for the colors again.

### OSC 52 Bridge

Terminal applications (e.g. tmux copy-mode) that write to the clipboard via OSC 52 escape sequences are bridged to the browser clipboard API. A browser can refuse a copy that has no user gesture: a toast then has a Copy button. The same toast appears for an inserted text above 1 MB, which is not sent.

### Copy Shortcuts

| Platform | Shortcut | Behavior |
|----------|----------|----------|
| macOS | `Cmd+C` (text selected) | Copies selected terminal text |
| Other | `Ctrl+Shift+C` (text selected) | Copies selected terminal text |

Fallback: `document.execCommand('copy')` when the async Clipboard API is unavailable or refuses. The focus stays where it was.

### Selection Visibility

- Terminal pane has explicit `user-select: text` (overrides workspace `select-none`)
- Selection background: Solarized blue tint (`#268BD2` at 30%) instead of terminal background color

## Terminal Fit

Custom fit calculation:
1. Disables browser-side xterm scrollback (`scrollback: 0`) because every embedded terminal attaches to tmux and tmux owns history.
2. Computes columns and rows from the parent size and xterm cell dimensions without subtracting a hidden scrollbar gutter.
3. Reserves one right-side cell as a DOM-renderer clip cushion. xterm v6 sets each row to `overflow:hidden`; the app keeps that vertical clipping but sets rows to `box-sizing: content-box` and adds matching right padding so the row clip box extends one cell beyond the terminal content width.
4. Initial dimensions are sent in the WebSocket URL query params.
5. `requestAnimationFrame` refit + `term.refresh()` after mount — ensures xterm canvas paints correctly on mobile where container dimensions may not be final in the first frame.

## Touch Scrolling

See [../mobile.md](../mobile.md) for full touch handling details. Summary:

- Touch events converted to synthetic WheelEvent on xterm's screen element
- Goes through xterm's normal wheel pipeline to tmux, which forwards it to a program that takes mouse input (an agent TUI) and else scrolls its own history
- `stopPropagation()` prevents xterm v6's document-level gesture stealing
- `touchcancel` handler for iOS interruptions
