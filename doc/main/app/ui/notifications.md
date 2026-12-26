# Notifications & Attention

Two-facet attention system. **Facet A** is live status (client-derived dots).
**Facet B** is *attention* — a finite, actionable feed (bell + badges +
interrupts) that is **server-projected and SSE-pushed**, so a hidden/backgrounded
tab still gets interrupted. There is no capped notification inbox.

## Owns

- The two-facet split (status dots vs. actionable attention)
- Attention projection + push pipeline (server → client)
- In-app toast / browser-Notification interrupt behavior
- Web Push for a device on which no page of the app is open

## Does Not Own

- SSE transport details (see [../data-model/api-contracts.md](../data-model/api-contracts.md))
- Persisted shapes (`events.jsonl`, watermarks — see [../data-model/persistence.md](../data-model/persistence.md))
- The `crashed` runtime status contract (see [../../architecture.md](../../architecture.md) and [../../cli/state-contract.md](../../cli/state-contract.md))

## Related Code

`server/src/lib/attention-engine.ts`, `server/src/lib/attention-projection.ts`, `server/src/lib/attention-runtime.ts`, `server/src/routes/attention.ts`, `server/src/lib/notify.ts`, `server/src/lib/eventsLog.ts`, `server/src/lib/ui-state.ts`, `server/src/lib/session-reconciler.ts`, `ui/src/hooks/useAttention.ts`, `ui/src/hooks/useSpeech.ts`, `server/src/lib/web-push/`, `server/src/routes/push.ts`, `ui/public/sw.js`, `ui/src/lib/webPush.ts`, `ui/src/hooks/usePushNavigation.ts`, `ui/src/components/PushToggle.tsx`, `ui/src/components/NotificationBell.tsx`, `ui/src/components/NotificationPanel.tsx`, `ui/src/lib/attentionContent.ts`

## What the User Sees

| Class | What | Ends |
|---|---|---|
| **Interrupt** and a row in "Needs you" | a question, a permission, a trust screen, a crash, a blocked task | when it is over, or the user dismisses it |
| **Interrupt** and a row in "Your turn" | the **answer**: the first turn that ends after a message of the user. **Finished**: the first time after that message that the session is idle and no session below it works; when the last agent ends and does not wake the session, the row says "Agents finished". A **question in the text**: `?` or `？` in the last 200 characters of the closing message, the first one after a message of the user | read, a new message of the user, or 3 days |
| **Quiet row** in "Your turn" | another idle of the session, with no work below it | the same |
| **History** in "Recent" | all other ends of turns, those of sessions that an agent started, and each `task_done` | `Clear` |

- "Your turn" is for the sessions of the user (`OWNED`), with one row for each, as the group with this name in the session list. A finished task is not in it. While the session works on, an unread answer stays, with the title "Replied".
- `userAt` of the session state tells when the user sent a message. -> See: [../../cli/state-contract.md](../../cli/state-contract.md#turns-turn--pastturns). Without it (a state file of an older version, or the run of a schedule before the user writes to it) only a question in the text interrupts. Another idle is a quiet row, or has no row while a session below it works.
- "Below" is the whole tree of `parentSession`, over all projects. Background shells and subagents of the provider are not in it.
- "Finished" waits until the last session below was idle for `FINISHED_HOLD_MS` (15 s), because its report can still wake the parent.
- Both live sections go by project, the oldest wait first: of the projects, and in each.

A question that an agent files with `yaco agent ask` is a silent row with buttons in "Needs you". -> See: [asks.md](../../cli/asks.md)

## Two Facets, Two Loci

A backgrounded tab suppresses client fetches (`useApi.ts` returns early while
`document.hidden`), but a push of the server still arrives. The two facets are
therefore computed in different places:

- **Facet A — STATUS dots — client-live.** Derived from the live session
  snapshot the client already holds (`useWorkspaceSessions`). Dots are not
  interrupts, so hidden-tab suppression is harmless. Includes the `crashed` dot.
- **Facet B — ATTENTION (bell, badges, interrupts) — server-projected + pushed.**
  The server is the only component that can push to a hidden tab, holds the
  global session+task+pin snapshot, and can stamp durable, cross-device-stable
  generations. It projects the actionable state and pushes it over a dedicated
  `attention` SSE event.

```
        ┌───────────── SERVER (attention authority) ─────────────┐
 cli    │  ~/.yaco/sessions/*.json ──fs.watch──┐                  │
(runtime)  (status incl. crashed, statusEnteredAt)                │
        │  .yaco/plan/tasks/** ────fs.watch────┐ │                │
        │                                      ▼ ▼                │
        │                       ┌──── attention-engine.ts ────┐   │
        │  hot reads (no GC):   │ • detect status/state EDGES  │   │
        │   sessions+tasks+pins │ • appendEvent (idempotent id)│   │
        │  ack/clear watermarks │ • project via attention-     │   │
        │  events.jsonl (durable│   projection.ts (pure)       │   │
        │   edge/generation log)│ • push `attention` SSE       │   │
        │  60s safety tick      └──────────────────────────────┘   │
        │  GET /feed  POST /ack /clear /dismiss(gen-exact)         │
        └──────────────────────────────────────────────────────────┘
                 │ SSE: `attention` (push, hidden-safe), `refresh`, `ui-state:changed`
                 ▼
        ┌──────────────── CLIENT ────────────────┐
        │  Facet A: status dots ← useWorkspaceSessions (live)│
        │  Facet B: useAttention ← `attention` SSE (direct)  │
        │    renders bell/badges; toast/OS + read-back;      │
        │    active-view → ack; lazy GET /feed; POST ack/clear│
        └─────────────────────────────────────────────────────┘
```

## Server Producer — `attention-engine.ts`

Change-driven, stateful producer. Keeps an in-memory cache of last-seen session
statuses + task states; on each recompute it diffs against the cache to find
status/state **edges** and appends each edge to the durable event log
**idempotently** (so history survives even a self-resolving edge), then projects
and pushes.

Recompute triggers: session fs-watch, task fs-watch, pin change
(`ui-state:changed`), and a 60s safety tick. Edge kinds and timing:

| Kind | Edge | Generation id | Tier | Timing |
|---|---|---|---|---|
| `session_crashed` | →crashed | `session_crashed:<proj>::<s>:<statusEnteredAt>` | critical | immediate |
| `session_blocked` | →blocked | `session_blocked:…:<statusEnteredAt>` | action | debounced session edge (`EDGE_DEBOUNCE_MS` = 1.5s held since `statusEnteredAt`) |
| `session_limit` | the first session that a usage limit stops | `session_limit:<text of the provider>`, with the day of the reset before a text that has only the hour | action | immediate |
| `task_blocked` | task→blocked | `task_blocked:<proj>::<id>:<stateEnteredAt>` | action | immediate |
| `session_idle` | active→idle | `session_idle:…:<statusEnteredAt>` | handoff(owned)/fyi(deleg); payload has `userAt` | debounced session edge (`EDGE_DEBOUNCE_MS` = 1.5s) + fixed ≥`MIN_PROCESSING_MS` (1.5s) work span (`idleAt − activeSince`) |
| `task_done` | task→done | `task_done:…:<stateEnteredAt>` | handoff | immediate |

User-interrupted idles are deliberately **silent**. The CLI marks an `idle` that comes from an
interrupt, or from a request that was denied in Chat, with `idleReason:'interrupted'`; the
engine skips live `session_idle` edge creation for that generation, boot
reconciliation does not create a missing idle event for it, and the projector
hides only the current interrupted idle generation. Older normal idle history for the same session remains visible.

**`/compact`** is no turn. The idle after it is the one before it (`beforeCompact`, `idleBefore` in the engine), so it makes no
row and takes none away, also when it starts at once after an answer.

**Usage limit.** An idle with `idleReason:'limit'` is silent in the same way. All sessions that stopped with the
same text and day of the reset make one `needsYou` item (`limitItems`, subject `sessions`), which interrupts once: one toast and one push for the limit, no
speech. More sessions that stop, or one that stops again after a continue too early, change only the number. The row has
**Continue all** (`POST /api/sessions/continue-stopped`). It counts in the global badge only, and goes when no session is
stopped. It comes after the questions. A stopped agent makes no "Agents finished" for its parent; the last turn
of the parent itself still shows. A tap on the push opens the bell.

**Boot reconciliation.** An empty cache cannot mean "no edges happened" — a
crash/block while the server was down must surface. On startup the engine treats
the current snapshot as truth for open ACT + current REVIEW, derives each
generation id, and id-scans `events.jsonl`; missing events are appended
idempotently. An idle session with no `notice` has no finished turn (it was only
started or restored), so boot makes no "Your turn" for it. `interrupt` is set `true`
only for a genuinely new live edge observed after boot — never for a pre-existing /
acked / boot-discovered condition, so a restart never re-toasts.

**Renamed session.** A generation id holds the session name. A session that appears with the
`sessionId`, status and entry time of a known one is that one under a new name: the engine
appends the edge under the new name with no interrupt, copies its first and last news since `userAt`, its `sessionReadAt` and its
dismissal, and a push that waits goes on under the new name. A push whose delivery runs is not sent again. The old name stays in Recent. Its pin moves when the old name is gone: the `createdAt` of the session decides, and a pin that is stored under an earlier name after the rename moves too.

**One interrupt.** An answer and a question in the text interrupt in the pass that finds the
edge. "Finished" can come later, while the session stays in that idle (`markNews`). If the last
agent ends after the session went idle, that is a `session_idle` edge of its own, with the
time of that end and `finished: true` (`detectFinished`): the user can have read the text
before it. The engine keeps in memory for which message of the user it told that. A later pin shows an old idle in "Your turn" with no toast and no push. An ACT that its
parent agent owns can still interrupt later, when it escalates. A task or a crash that
the engine sees for the first time (a project is added, a task leaves the archive)
does not interrupt when its edge is older than `OLD_EDGE_MS` (10 min).

`attention-runtime.ts` wires the engine to the concrete fs readers
(`readAllSessionsFromStateFiles` — a **hot** state-file read carrying
`crashed`/`statusEnteredAt`/`exitCode`/`spawnedBy`, not the CLI reconcile path —
plus `loadTaskStore`, pins, watermarks) and exposes `currentAttentionSnapshot()`
for cold `GET /feed` mounts.

## Server Projector — `attention-projection.ts`

Pure (no fs/clock/SSE), server-owned, never imported by the client (the client
mirrors the JSON shape). Builds `AttentionSnapshot`:

- **ACT** (`needsYou`) — live session `blocked`/`crashed` or task `blocked`, run
  through one **disposition pass** per condition: `ACKED` if the user dismissed
  that exact `generation` (tombstone), else `SUPPRESSED` if a delegated block is
  owned by a fresh live parent (see Owner routing), else `NEEDS_YOU`. Only
  `NEEDS_YOU` reaches the bell; `SUPPRESSED` shows nowhere while live; `ACKED` and
  resolved both fall to Recent. **No dedup fold** — a task block and its bound
  blocked worker are two independent, individually-dismissible rows. Open/resolved
  is still derived live (no stored open flag); only the explicit user dismiss is
  stored (the per-generation tombstone, -> See: [../data-model/persistence.md](../data-model/persistence.md)).
- **REVIEW** (`ready`) — at most one row for each **OWNED** live session that has no
  open ACT (`buildReview`): its current idle when nothing below it works, else its newest
  news (`newsOf`: an answer or a question in the text) since `userAt`. The row needs
  `tsMs > max(projectReadAt, sessionReadAt)` and an age below `READY_MAX_AGE_MS` (3 days).
- **Recent** (`recent`) — read/resolved/FYI history, newest first, with rows
  `tsMs ≤ recentClearedAt[proj]` hidden (clear watermark). Every ACT-typed Recent
  row (`session_blocked`/`session_crashed`/`task_blocked`) renders muted
  past-tense (`tier:'fyi'`) unconditionally — live `NEEDS_YOU`/`SUPPRESSED`
  generations are held out of Recent, so any ACT row that reaches it is
  acked-while-live or resolved (never an open question).
- **Badges** — `badgesByProject`, `badgesBySession` (collapsed-parent subtree
  rollup), and `global` = surfaced `needsYou` + unacked REVIEW; tier precedence
  red → orange → yellow. No ACT fold → each dismissible row counts.
- **Owner routing** — `ownerClass`: `spawnedBy='user:*'` or pinned → OWNED;
  `spawnedBy='agent'` → DELEGATED; unknown → OWNED (fail-safe: notify). Computed
  at projection time, so a later pin reclassifies. For **ACT** this drives
  `SUPPRESS`: a `session_crashed` and a `task_blocked` always page; a delegated
  `session_blocked` other than a permission is suppressed only while its immediate same-project parent is
  live + `processing` + the block's age `< GRACE_MS` (10 min) + not future-dated —
  otherwise it fails open and pages (pinned ⇒ OWNED ⇒ pages). `nowMs` is injected
  by the engine/cold-feed so the projector stays pure.

## A permission request of a child

A session that an agent started asks that agent first (`ASK_PARENT_MS`, 60 s; Claude refuses some
requests itself after 2 minutes, so the user needs the rest). The engine holds the request from its
first look, and after the debounce runs `yaco agent ask-parent`. -> See: [prompts](../../cli/prompts.md#the-parent-first)

| Then | The user |
|---|---|
| the parent answers in time | sees only "Asked its parent" in the row of the session (`withParent` of the snapshot) |
| the time is over | gets the row in the bell, the toast and the push |
| the parent is gone, blocked, crashed or at its usage limit, or the command failed | gets them at once |
| the session is pinned | gets them at once |
| the server started again meanwhile | gets them at once, perhaps a second time (only a request younger than 2 minutes) |

The time is only in memory, so each doubt goes to the user. When two subagents of a child ask at once, the parent hears only of the one on the screen; the other goes to the user when the time is over. The parent can be in another project.

## Row anatomy & the `notice` field

Each bell/toast row is a **scan line** + a **content line**. A bell row looks like a
row of the session list and has its parts: the state mark (`StateMark`), the bold name, the
short age (`shortAge`). In Recent the mark and the state label have no color.

- **Scan line** — the **identity** (`identityKey`: session name or task id)
  anchors it. While yaco made the name of the session (`isNameMade`), its task has this place, also in the next-up
  pill and the push (`subject.task`, 100 characters at most, 40 columns in the title of a push, where a Chinese character counts as two, so that a phone still shows the project). `sessionName` stays the key of a click and an ack; on a desktop a notice is as wide as the session list (272 px), however long the task is; the project and the age are faint right-aligned meta. `ListChecks` marks a
  task of the task graph, which opens in a different place than a session; the toast also
  has `SquareTerminal` for a session. A coalesced `count` shows as a small chip.
- **Content line (the hero)** — the **state label** (`stateLabel`) leads in its
  tier color, then the captured `notice` on its own ≤2 lines (toast ≤3). This is
  the highest-information content for the state; the location is **not** repeated
  here — the scan line already carries identity + project. A toast of an answer has no
  state label (`alertParts`).

The notice is one transient string, `SessionState.notice`, **captured by the CLI**
and flowed through the existing session-state read — no app-side `~/.claude` /
`~/.codex` read (the log-access boundary stays intact).

| State (label) | notice source |
|---|---|
| `Has a question` | hook `tool_input.questions[0].question` — Claude `AskUserQuestion` + Codex `request_user_input`, identical shape |
| `Needs approval` | `${tool_name}: ${arg}` from the gating hook `tool_input` (`command` / `file_path` / `cmd`); bare tool name only when no arg |
| `Your turn` (idle), `Replied` (works on) | `last_assistant_message` of the `Stop` / `StopFailure` hook, in both providers. Not the log: Claude can write the answer there after its hook, and the last one is then of an older turn. Without that field the row has no text, but a failed turn (`StopFailure`) then takes the error of this turn from the log |
| `Usage limit` | the text of the provider, with the reset time |
| `Done` / `Blocked` (task) | the task title (`Task.title \|\| id`), set in `readTasks` |
| `Crashed (exit N)` | — `notice` ignored; the exit code is already in the label |

**A question beside the work.** Codex can ask and go on, so the status stays
`processing`. The session state then has `turn.question`, and `readSessions` in
`attention-runtime.ts` gives that session to the engine as `blocked(question)`, entered
when it asked. The bell, the toast and the push follow from that. A message of the user
or the end of the turn ends it; an unanswered one is then "Your turn". The status dot
stays that of a session at work, and as a parent it still owns the blocks of its agents
(`workingSince`). While a permission hides the question, the snapshot has it in `hidden`: the
question keeps its dismissal, and its push waits until it is back. A block that the parent
agent owns is in `hidden` too: a push that waits for it goes out if the block escalates. An interrupt has no hook, so the item can stay for some seconds after a
Stop, as the status does.

- **Capture (CLI).** Written in `applyHookEvent` (question/permission — pure) and
  the hook wrapper (idle — impure, reads the provider log). `setStatus`
  clears `notice` on every status/blocked-reason **edge** (the same predicate that
  re-stamps `statusEnteredAt`), so stale question/permission text never leaks into
  trust/idle/crash; a payload-bearing event then refills it (payload-less
  re-affirmations never clear). A closing message that is too long loses its middle and keeps its last 300 characters (`clampClosing`). Sanitized + clamped to ≤2000 chars by `clampNotice`
  (`yaco-cli/core/agent`) at capture — it carries the (near-)full final message (the
  read-back paraphrases it; the toast shows a teaser) and lands in the durable
  `events.jsonl` payload, so it is bounded on-disk retention, not purely transient.
- **Render (server projector).** `noticeText(notice)` sets `message` at all five
  message sites to the trimmed notice, or **`''` when absent** — no location filler
  (the scan line already carries identity + project). **ACT (`needsYou`)** reads the
  live snapshot notice (`s.notice`/`t.notice`); **REVIEW (`ready`) + Recent** read
  the event-payload notice captured at edge-append (`metaOf`). `session_crashed` is
  always `''` (the exit code is in the title). The debounced session edge appends
  from the **fresh snapshot at fire time** (it re-reads state each recompute), so a
  notice that fills during the 1.5s window (e.g. `permission_prompt` then
  `PermissionRequest`) is still captured in the durable edge.
- **Render (web client).** `noticeContent` renders `message` verbatim and
  `stateLabel` maps the id-bearing task titles (`Task done: T1`) to a bare verb
  (`Done`/`Blocked`) so the identity is never double-printed. An empty `message`
  means the content line is **just the state label** (a crashed row →
  `Crashed (exit 1)`; a no-notice idle → just `Your turn`). The toast and the OS
  `Notification` use `alertParts`.

## SSE Delivery — `notify.ts`

Exports:

- `broadcastAttention(snapshot)` — pushes the live part of the projected
  `AttentionSnapshot` as an `attention` SSE event: the body of
  `GET /feed?limit=0`, with no Recent rows. Handled by the client **directly** (not via the
  document-hidden-gated polling path), so a hidden tab still fires interrupts.
  A push goes out only when the live part or the first Recent page changed, or a
  client joined since the last one. A push
  outranks the answer of each feed request that started before it.
- `broadcastUiStateChange()` — the event `ui-state:changed`, a re-fetch signal (ack/clear/pin
  mutations) for the pinned sessions of all clients. `useAttention` does not listen: each of
  these mutations also pushes the snapshot.
- `emitRefresh(channel, scopes?)` — lightweight refresh signal without content; `scopes` names the projects that changed.
- `addSSEClient` / `removeSSEClient` — registry of the clients, on `/ws/notifications` (`notify-socket.ts`) and on `/api/notifications/stream`.

## Client Consumer — `useAttention`

`useAttention(activeTarget, onItemClick?, onSpeak?)` in `ui/src/hooks/useAttention.ts`:

- **Cold mount** → `GET /api/attention/feed?limit=0` for the initial snapshot. It
  has no Recent rows; the open bell reads them itself (`NotificationPanel`).
- **Live** → subscribes to the `attention` SSE event directly (hidden-safe) and
  replaces the snapshot.
- **Interrupts** → a newly-seen `interrupt` item fires a sonner `toast.custom`
  (visible; in a mobile layout one line in its place, see [mobile.md](mobile.md#notices-and-toasts)) or one `new Notification` (hidden, only when permission granted);
  a burst collapses to one summary. Dedup by generation (`seenInterrupts`) so a
  reconnect/re-projection never re-toasts. In **both** branches the same batch is
  passed to `onSpeak(items)` for voice read-back — so the spoken set equals the
  surfaced set regardless of visibility (a hidden/background tab still reads the
  reply aloud, audio engine permitting). -> See: Voice read-back below.
- **Active-viewing guard** → the session that is attached and shown, in a page that is
  visible and has the focus, gets no toast. Its interrupt is still read aloud and reported
  as shown, and its "Your turn" row is acked at once, so no other device gets a push for it. An ACT
  is never acked by a view: it needs an explicit ✕, and a device on which it is not in front
  still gets its push. Live dot unaffected.
- **OS permission** is requested **only on a user gesture** (the first bell
  interaction via `requestPermission()`), never on mount.
- Returns `{ snapshot, ackSession, ackTask,
  dismissNeedsYou, clear, requestPermission }`. `dismissNeedsYou(row)`
  POSTs `/attention/dismiss` with the row's `{project,kind,key,generation}`; on
  204 it optimistically drops the row + decrements the badge, on 409 it silently
  refetches (the row resolved/re-entered between render and click).

## Web Push

A push reaches a device on which the app is closed. Each device turns it on for
itself: the switch at the bottom of the bell panel (`PushToggle`). Setup:
[workflow.md](../../../dev/app/workflow.md#push-notifications).

**What is pushed.** `session_blocked` ("waits for you") and `session_idle`
("finished"), one time for each generation. The push queue reads the `interrupt`
items of the projected snapshot, so owner routing, pins, dismissals and silent
interrupted idles apply to it with no second set of rules. Crashes and tasks are not
pushed. The title is `<session> · <project>`. The body is the state and its text
(`Needs approval: Bash: npm install`), at most 120 characters. An answer stands alone,
without "Your turn", and without its Markdown (`answer`, made by `withoutMarkdown` in the
projection). The toast and the `Notification` of a hidden page follow the same rule
(`alertParts`).

**No double alert.** The page reports what it has shown, and the server sends to the
devices that did not report:

```
engine snapshot ──► PushQueue.onSnapshot ──► SSE `attention` ──► page
                       │ holds 5 s                                │ toast, or `show` event
                       │ ◄──────── POST /api/push/shown ──────────┘ of its Notification
                       ├─ not actionable any more (answered, read, dismissed) → dropped
                       └─ timer → fresh read of the disk: still actionable? → each subscription that did not report → push service
```

- A visible page reports an interrupt when it makes the toast, and all actionable
  items when it loads the feed (the page was opened, came back, or lost the SSE
  stream for a time). A hidden page
  reports from the `show` event of its `Notification`.
- A page that names an item of "Your turn" while the user is at it (it has the focus, and a key,
  pointer or wheel event in the last 60 s) reports it to `POST /api/push/seen`: then no device
  gets the push. The line of a phone names the first item of a burst, a toast the first four. An
  item of "Needs you" still goes to each other device.
- A page that is closed or frozen cannot report, so its device gets the push. The
  server has no presence state that could be wrong.
- At the end of the 5 s the queue projects the state again from the disk: an answer or a
  read can be saved while the engine has not projected it yet.
- The queue gets the snapshot before the SSE clients. A report thus finds its item.
- A lost report gives a repeat, never a miss. `tag` = generation, so a second push
  for a generation replaces the first.
- A restart of the server in the 5 s loses the push. The item is still in the bell.

**Service worker (`sw.js`).** `push` and `notificationclick` only: no `fetch` handler
and no cache, so it cannot serve an old app. Each push shows a notification, because
iOS cancels a subscription that gets pushes without one. A tap sends `open-session`
to an open page and focuses it, or opens `/?project=…&session=…`;
`usePushNavigation` handles both, also for a session of another project. A page that
comes back from the background can have an old session list, so the attach intent waits
up to 10 s for the session to appear, and then says that it cannot find it.

**States.** `on`, `off`, `denied`, `needs-install` (iOS outside a Home Screen app),
`unsupported` (no HTTPS, or no Web Push) and `unknown` (the server did not answer). A
subscription made with another server key is `off`. When the app starts and when the
panel opens, a device with push on gives its subscription to the server again.

**Server (`lib/web-push/`).**

- `store.ts` — the VAPID key pair and the subscriptions, in one file of mode 0600.
  -> See: [../data-model/persistence.md](../data-model/persistence.md)
- `subscription.ts` — the SSRF boundary. The server sends requests to a URL that a
  client gave, so it accepts only `https` URLs of the known push services (Google,
  Apple, Mozilla, Microsoft), with no port and no credentials. The request follows no
  redirect.
- `send.ts` — encrypts (RFC 8291), signs (RFC 8292) and sends one message. An offline
  device gets only the newest message of a session, for up to 4 hours.
- 404 or 410 from the push service removes the subscription. A 429, a 5xx or
  no answer gets one more try after 2 s, if no newer message of the session was sent and the
  device did not show the item. Without outbound internet the send fails with a
  warning, and the app works as before.
- `/api/push/*` refuses a foreign `Origin`. Without that, any web site could subscribe
  its own browser with a plain cross-site POST and read the notices. The trusted origins
  are those of the terminal WebSocket: loopback, `.local`, private-LAN addresses and
  `YACO_ALLOWED_HOSTNAMES`; `WORKFLOW_CORS_ORIGINS` limits them to an exact list.
- The log never has an endpoint, a key or a payload.

**Privacy.** A push goes through the push service of the browser vendor (Apple, Google,
Mozilla, Microsoft). The content is encrypted for the device, so the vendor cannot read
it, but the vendor sees the IP address of the server, the time, the size, and an opaque
code (`Topic`) that is the same for all pushes of one session. The
content is the name of the session (or its task, the start of the first prompt) and of the project, the state, one line of the notice
(120 characters at most), and the event id. The contact in the
signature is a fixed neutral address, not the user.

## Notification Bell & Panel

`NotificationBell` (`ui/src/components/NotificationBell.tsx`) — self-contained
bell + badge + panel; `App` has the open state, because it places the toasts.

- Used in desktop header (App.tsx) and mobile header (`notificationBell` slot).
- Badge = `snapshot.global` (count + tier color) via `BadgeCount`.
- Props: `{ snapshot, onItemClick, ackSession, ackTask, dismissNeedsYou, clear, requestPermission, voiceReadback, size? }`.
- A 🔊 **read-aloud toggle** sits beside the bell button (not in the panel), so it
  shows in both the desktop top-bar and the mobile chrome and its on/off state is
  glanceable. Hidden when `voiceReadback.supported` is false. -> See: Voice read-back.
- The first bell open is the user gesture that may request OS permission.
- Opening/clicking a **Your turn** (handoff) item acks it (a REVIEW the user has now
  seen). A **Needs-you** (ACT) row carries a ✕ that dismisses that generation
  (`dismissNeedsYou`, `stopPropagation` so the row body still routes); clicking
  the row body only navigates — it does not ack/dismiss. **Mark all read**
  dismisses every surfaced Needs-you row by its generation and acks each "Your turn" row
  by subject — never an ack of the project or `recentClearedAt`, so it can't pre-suppress a
  later-escalating delegated block; drives the badge to zero and shows even in a
  Needs-you-only snapshot.

`NotificationPanel` (`ui/src/components/NotificationPanel.tsx`) — dropdown with
three sections: **Needs you** (`needsYou`), **Your turn** (`ready`), **Recent**. The first two
show their number of rows.
It reads Recent (`fetchRecent`, the first page) when it opens and again after each new
snapshot while it is open; after a failed read it says so and tries again each 5 s. Each Needs-you (ACT) row carries a ✕ (generation dismiss). "Clear"
sets the clear watermark for every project that has a Recent row. The Web Push
switch of this device is below the sections. Click-outside /
Escape to dismiss.

## Voice read-back (TTS)

Speaks the surfaced notification aloud — the output
half of voice (STT input is `useVoice`; -> See: [../frontend/hooks.md](../frontend/hooks.md#usevoicets)).
**Server-first neural** with a browser fallback: the notice is paraphrased into
natural spoken text (Groq) and synthesized with a neural voice (edge-tts), played
through a reused `<audio>`; the browser **Web Speech API** (`speechSynthesis`) is
the degradation tier. `ui/src/hooks/useSpeech.ts` + `speechTextFor` in
`ui/src/lib/attentionContent.ts` + [POST /api/voice/speak](../backend/routes.md#voice).

Three strict tiers, each a degradation of the one above — no dead ends:

```
speechTextFor(items)  ->  POST /api/voice/speak {text}
   -> Groq paraphrase into natural spoken text (info preserved, tables described; without a key or an answer: `speakable`)
   -> edge-tts neural synth -> mp3 -> <audio> plays              [neural + rewrite]
on 502:                          speechSynthesis.speak(`spoken` of the answer)  [browser TTS]
on network / play-reject:        speechSynthesis.speak(rawText)  [browser TTS, raw]
on no audio path at all:         toast still shows, silent        [silent]
```

- **Trigger.** `App.tsx` passes `onSpeak = speak(speechTextFor(items))` to
  `useAttention`, which calls it for each batch that it surfaces, also in a hidden tab. ACT + REVIEW interrupts speak; FYI never interrupts.
- **What it says.** `speechTextFor`: single item → `"<stateLabel>. <notice>"`
  (empty notice → just the label, e.g. `Crashed (exit 1)`); a burst → a count
  summary (`"N agents need your attention"`), never N messages.
- **Display/speech fork.** The `notice` now carries the agent's (near-)full final
  message (`NOTICE_MAX` 2000). Speech reads the **whole** notice (`noticeContent`) and
  **paraphrases** it — preserving the information, describing a table in spoken words
  rather than summarizing it away. The panel clamps it to a
  ~200-char teaser (`noticeDisplay`), and the toast and the OS notification do the same or show `answer`, so the visible surfaces stay terse and the
  speech-only paraphrase never alters the record.
- **`useSpeech`** → `{ supported, enabled, setEnabled, speak }`. `enabled` is
  opt-in, **persisted** (`localStorage` `yaco.voiceReadback`, default off).
  `supported` is a **pure client audio check** (can this browser play `<audio>`),
  **independent of `/status`** — the neural path needs no `speechSynthesis` and
  edge-tts needs no key, so the 🔊 toggle shows ~everywhere.
- **Latest-wins (`speakIdRef`).** A bare `AbortController` isn't enough: a stale
  request can reach its `catch` or a rejected `play()` *after* a newer `speak()`
  and fire the browser fallback over fresh audio. A monotonic `speakIdRef` gates
  every post-`await` action; an `AbortError` never falls back. Toggle-off and
  unmount bump the generation so a re-enable can't resurrect an in-flight branch.
  `enabled` is read through a **synchronous ref** → toggle-off silences in the same tick.
- **One window reads.** Each window of a browser gets the notice. `speak(text, key)` takes a
  Web Lock with the generations as its name; the window that gets it reads, and keeps the lock
  until it closes. A window without a gesture claims 500 ms later, because it can be mute.
  When that window closes early or cannot play, no other one reads the notice.
  Without a secure context there are no locks, and each window reads. The toggle follows the
  other windows through the `storage` event.
- **One message.** The first 502 shows one toast: the browser voice reads
  instead. It comes again only after the service worked in between (`yaco.voiceFallbackTold`).
- **Dual gesture prime.** iOS gesture-locks each audio path separately. `prime()`
  unlocks **both** in one gesture — a silent-mp3 data URL on the *same reused*
  `<audio>` element + a `volume:0` utterance — from the toggle tap, or a one-shot
  `click` after a reload-restored `enabled` (the `pointerdown` of a finger is no gesture for sound). **Known gap** (web audio policy):
  a notice arriving before the first tap shows its toast but isn't spoken.

## Surface Chips & Badges

- **Session row**: the state mark says the status of the session itself, never that of a
  subtree. A session with an unread REVIEW has the mark "Your turn". The groups of the list
  come from `needsYou` and `ready`. -> See: [sessions](workspace/sessions-and-terminal.md#ordering)
- **Collapsed parent** → its own mark, the subtree badge (`badgesBySession`), and the hidden
  child that asks.
- **Project row** → `active/total` status count **and** the actionable attention
  badge (`badgesByProject`), kept separate.
- **Task "blocked" chip** (task graph, `App.tsx`) derives from live `needsYou` +
  current task state — **not** from Recent. A dismissed or resolved `task_blocked`
  (now a muted past-tense Recent row) no longer lights the chip. The **"done" chip**
  derives from `recentDone`: the newest 200 `task_done` tasks in Recent.

Colors come from `ui/src/lib/attentionColors.ts` (no hardcoded `--sol`).

## Confirmation Dialogs

Destructive actions (remove project, delete file) use the `ConfirmDialog`
component instead of native `confirm()`. Error feedback uses `toast.error()`.
