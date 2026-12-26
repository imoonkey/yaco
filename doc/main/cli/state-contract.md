# State Contracts

The agent runtime exposes two distinct contracts: a **persisted contract** (on-disk state files) and a **runtime contract** (CLI JSON commands). The persisted contract is eventually consistent; the runtime contract is authoritative.

## 1. Persisted Contract — State File

The on-disk file is a crash-safe snapshot and filesystem-change signal.

```
${YACO_HOME:-~/.yaco}/sessions/<handle>.json
```

> Path resolution: `src/lib/core/agent/session-state.ts#stateDir()` → `YACO_AGENT_SESSIONS_DIR` env var if set, otherwise `src/lib/core/paths/yaco-home.ts#sessionsDir()` → `${YACO_HOME:-~/.yaco}/sessions/`. The override exists as an explicit test/escape hatch; downstream consumers (workflow server) track the default YACO root only.

### Schema

```typescript
interface StateFile {
  handle: string                              // = tmux session name = filename (sans .json)
  provider: "claude" | "codex"                // agent type
  sessionPath: string                         // absolute cwd where session launched
  pid: number                                 // agent CLI PID (0 during early bootstrap)
  sessionId: string                           // resolved id, resume id, or "pending:awaiting-first-prompt"
  status: "starting" | "idle" | "processing" | "blocked" | "crashed"  // lifecycle status
  statusEnteredAt?: string                    // ISO time the current status was entered (stamped on every transition)
  exitCode?: number                           // agent process exit code; present iff status === "crashed"
  blockReason?: "permission" | "question" | "trust"  // only when status === "blocked"; absent there: an unknown startup screen
  idleReason?: "interrupted" | "limit"        // only when status === "idle": the user stopped the turn or denied its request, or the usage limit of the provider did; no "Your turn"
  createdAt: string                           // ISO 8601; `start` adds three random digits after the milliseconds, so it is an id
  spawnedBy?: "user:web" | "user:terminal" | "agent" | "schedule"  // spawn source, captured once at start
  parentSession?: string                      // parent handle; present only when spawnedBy === "agent"
  parentCreatedAt?: string                    // `createdAt` of the parent: tells it from a later session of that name
  parentSessionId?: string                    // `sessionId` of the parent, also after its `/clear`: proves the parent after its restart
  scheduledCommand?: string                   // a slash command of a schedule, until its hook comes
  userAt?: string                             // ISO time of the last message of the user
  turn?: { id: string; startedAt: string;     // the open turn; not present when idle
           question?: { text: string; at: string } }  // asked while the agent goes on
  resumedFrom?: string                        // provider session id given to --resume or `resume <id>`
  startFlags?: string[]                       // of the start, for a restore; absent when one is not known to yaco. In no JSON output
  permissionMode?: string                     // of the last hook that told it, in the words of the provider
  restoredAt?: string[]                       // the starts by `yaco agent restore` in the last 6 hours
  lostAt?: string; wasAlone?: boolean         // only in `.lost/`, see lifecycle.md#lost-sessions
  notice?: string                             // what the current state is about: the question, the permission request, or the last message
  pastTurns?: string[]                        // ids of the last 8 turns that ended or were replaced, newest last
  beforeCompact?: { statusEnteredAt, idleReason?, notice? }  // only during a `/compact`: the idle before it, which comes back at its end
  compacting?: true                           // a compaction runs, a `/compact` or one in a turn: only shown
  pane?: string                               // tmux pane id of the agent; only in a tmux session that yaco did not start
  processStart?: string                       // start time of `pid`; only with `pane`, on Linux
}
```

`statusEnteredAt` is stamped by `setStatus` (`model.ts`) only on a real status
*transition* — re-affirming the same status leaves it untouched. It is the
durable **status-edge generation** key the app's attention engine derives its
generation id from, so re-seeing the same edge never re-notifies. `setStatus`
also clears transient edge fields (`notice`, `blockReason` when leaving blocked,
and `idleReason` when leaving idle / entering a new edge) so an interrupt-derived
silent idle can never bleed into a later normal idle.

### Sessions of the user (`pane`)

The user can open a tmux session in any terminal and start `claude` or `codex --no-daemon` in it. The hook configs are global, so its events arrive. The first `SessionStart` or `UserPromptSubmit` whose session id nobody holds makes the state file (`adopt.ts`, `whoami.ts#unmanagedAgent`) when all of this holds:

- The hook runs below an interactive provider process. Not `claude -p`, `codex [options] exec`, an agent in an agent, or the shared Codex app-server.
- `$TMUX_PANE` on the **default** tmux server has a process that is an ancestor of the hook. So a session on another socket (`tmux -L`) stays out.
- The name of the tmux session is a valid handle, and it has no state: one agent for each tmux session, the first one.
- The session does not say no: `tmux set @yaco off`, or `set -g @yaco off` in `~/.tmux.conf` for all. An agent that has a state already keeps it until it ends.

The event then takes the normal path. `pane` is the only mark of such a session:

| What | With `pane` |
|---|---|
| tmux target | that pane (`=<handle>:.%12`), whatever the user looks at |
| End | the process `pid` is gone, or on Linux another one has its number (`processStart`; `session-state.ts#hasEnded`); the pane is a shell of the user and tells nothing. A `SessionEnd` that comes from this process deletes the state at once, but not after `/clear` or `/resume`; else `list --reconcile` |
| Keys and text of the CLI | only while the agent runs (`tmux.ts#keyTarget`): the shell would run them |
| `kill` | ends the pane, not the other windows. When the agent has ended, it ends nothing: it deletes a state that is there, and without one it is a `CONFLICT` that names the tmux command for the complete session |
| `whoami` | another pane of the same tmux session is the user, not the agent |
| Crash | none: there is no wrapper, so no `crashed` status and no exit report |

A plain `codex` of 0.180 or later runs its hooks in the app-server, with the environment of another session, so it cannot be recognized.

### Turns (`turn` / `pastTurns`)

A hook payload names its turn: `prompt_id` in Claude, `turn_id` in Codex. `UserPromptSubmit` opens the turn, and `PreToolUse` too, because the prompt event of a turn can come late or not at all. A prompt that is queued during a turn names that turn, so `startedAt` stays. `setStatus` ends the turn on `idle` and `crashed`, whoever writes that. (The shell fallback of the wrapper changes only the status, so a crashed file can have a `turn`; readers ignore it.) No hook changes a `crashed` session.

`userAt` tells which work the user asked for. A `UserPromptSubmit` sets it, also one during a turn, and so do the answer to a question and a plan that the user refuses with a text. These prompts do not count: a [marked message](providers.md#messages-between-agents) of another agent, a `<cross-session-message>` of Claude, `<task-notification>` (the end of a background task), the prompts of a schedule (the first one, a marked one, and a slash command that `yaco agent send --scheduled` noted in `scheduledCommand`), and a timer of Claude. The payload of a timer looks like the user; its log record has `promptSource: "system"`, so the hook waits up to 0.5 s for the record of a prompt that opens a turn and then puts the old `userAt` back. With no record the prompt is of the user. A state file of an older version has no `userAt` until the next message.

`turn.question` is what Codex asked with `request_user_input_async`: the first question of the last call. The `PreToolUse` of the call sets it. A `UserPromptSubmit` removes it, also one of the same turn: any message is an answer. It goes with its turn, and stays over a permission. `agent list --json` has it as `question` while the status is `processing` or `blocked`. -> See: [prompts.md](prompts.md#question-tools)

Hooks are separate processes and an interrupted turn has no `Stop`, so an event can come after its turn is over. An event of a turn in `pastTurns` is **late** and changes nothing:

| Event | Late when its turn is in `pastTurns` and |
|---|---|
| `Stop`, `StopFailure` | the session is not `idle`, because it would end the work that came after it; or it is not the last one |
| `PostToolUse`, `PostToolUseFailure` | always: it would set `processing` after `idle`, or hide what the next turn asks |
| `PreToolUse` | another turn is open, it is not the last one, or it was interrupted (`idleReason`). If not, the last turn goes on: a Stop hook of the user can demand that |

An event with no turn id, with one that does not match `[A-Za-z0-9_-]{1,100}`, or of a subagent (`agent_id`) keeps the last-event rule. But the end of a tool of a subagent changes nothing while the session is `idle`: only its next call is new work.

### Running tools

```
${YACO_HOME:-~/.yaco}/running/<handle>/<turn>.<call>.json    { id, tool, detail, startedAt }
```

One small file for each call that runs, written by the same hooks (`live-store.ts`) and read by `readLiveTurn` (`live.ts`). `id` is the id of the call in the provider log. `detail` is its command, file, pattern or query in one line of at most 300 characters; for a patch of Codex, the files in it. A command is without the `cd`, the variables and the `set` before it (`commandSummary`); one with a `$(…)` stays, because that can be the work. It comes from a list of known fields (`tool-input.ts`), because another field can hold content, such as the keys that Codex types into a process.

| Event | Action |
|---|---|
| `UserPromptSubmit` | make the folder, delete the files of other turns |
| `PreToolUse` | write the file, unless the event is late |
| `PostToolUse`, `PostToolUseFailure` | delete the file |
| `Stop`, `StopFailure` | delete the files of its own turn |

- **It is not in the state file.** A `Stop` gives up when that file changed in its pause, and each change of it wakes the attention engine. So the file of a tool cannot hold back the idle state or cause a notification. (A new call of the main agent in the pause of a `Stop` does cancel that `Stop`, by its prompt record: the agent goes on.) An error with these files is reported on stderr, and the status is written without them.
- **One write with the state.** The hook changes the turn and its files under the state lock, and follows a rename. A late event touches only the files of its own turn. A reader takes only the files of the open `turn`, and none while the session is not `processing` or `blocked`.
- Events of a subagent, with no turn id, or with a call id that does not match `[A-Za-z0-9_-]{1,100}` write nothing.
- A call that was interrupted or declined gets no `PostToolUse`, in both providers. Its file stays until the next prompt. So a reader that knows the log also checks it for a result.
- A command can hold a secret: the folder is 0700, the files are 0600. The folder goes with the state file (`kill`, reconcile), moves with a `rename`, and `list --reconcile` deletes one that has no session.

### Background work

```
${YACO_HOME:-~/.yaco}/running/<handle>/background.json    { createdAt, logId, isComplete, tasks: [{ id, kind, since: { size, time }, description?, command? }], refused? }
```

The shells, monitors and subagents that Claude runs in the background, and the [shells of Codex](#shells-of-codex). The hooks tell what starts, and the log tells what ends. So the hooks keep a list (`background-store.ts`), and a reader takes from it what has its end in the log (`readBackground`, `background.ts`). `since` is the size of the log and the time when the task was known to run. The reader looks from 2 MB before that size, because a hook runs a moment after its event; for an agent, which can end more than once, the time says whether an end is the last one.

| Event | Action |
|---|---|
| `SessionStart` (`startup`, `resume`) of a new process | an empty list |
| `SessionStart` with a new log (`/clear`) | a list that is not complete: it collects what starts, and the next `Stop` completes it |
| `PostToolUse` | add the task that `tool_response` names: `Bash` (`backgroundTaskId`, also after Ctrl+B), `Monitor` (`taskId`), `Agent` (`agentId`, `isAsync`), `SendMessage` (`resumedAgentId`). This includes the shell of a subagent, which the main log does not have. `TaskStop` removes one: the log has no end for it |
| `Stop` | `background_tasks` replaces the list. A task that another hook changed during the pause of the `Stop` stays as it is. For an agent its time is 2 s earlier, because the agent can end before the hook runs |
| `PreToolUse` of a known subagent | it runs again: one that ended to wait for its own shell wakes with no other sign |
| an event of a turn that is over | nothing: the `Stop` of that turn has told all |

The end is an enqueued `<task-notification>` with the id and a `<status>` (`completed`, `failed`, `killed`, `stopped`), or with the event `[Monitor expired after <time> with <n> events delivered`. Claude logs it at once, also during a turn and when the user stops the task.

- **It is not known, and the reader gives null,** when the file is of another process (`createdAt`) or another log (`logId`), when the list is not complete, when more than 4 MB (Codex: 6 MB) were logged since, or when the file cannot be read.
- A subagent that ended stays in the list, 50 at most, because it can wake up. The next `Stop` sets its `since` to null. Its first event is the next tool call: until then it is not counted.
- Not counted: workflows, teammates, cloud sessions, MCP tasks and timers.
- It is written under the state lock and is no part of the state file, for the same reasons as the running tools. `description` and `command` are those of the agent, 300 characters at most; it has no output of a task.

#### Shells of Codex

Codex leaves a command that takes long in the background, and a command also goes on after a Stop of the user. No hook tells either, and none tells the end after the turn; the log has a `CommandExecution` with the id of the call at the end. So `nextCodexFile` holds each command from its start:

| Event | Action |
|---|---|
| `PreToolUse` of `Bash` | add the call |
| `PostToolUse` of `Bash` | remove it |
| `UserPromptSubmit`, `Stop` | remove what has its end in the log, and set `since` to now, so that no reader looks far back. With more than 32 MB since then all are dropped |
| `Stop` | a call that a hook of the user refused has no `PostToolUse` and no record. So `refused` is what the list has more than the terminal says ("2 background terminals running", `codex-terminals.ts`), and the reader takes it off. Behind a dialog or in a narrow pane the terminal says nothing, and `refused` stays. Nothing says which call it was, so the list behind the count can have more rows than the count: one for each refused call |
| an event of a subagent | nothing: its commands are in its own log |

`readBackground` does not count the running tools of the open turn, which the working row shows. After a Stop of the user the status is late by some seconds, so a `turn_aborted` of that turn in the log ends it here too.

### Live text

```
${YACO_HOME:-~/.yaco}/live-text/<sessionId>.jsonl    <seconds>\t<payload of MessageDisplay>
```

The reply that Claude writes now, before its log has it. Claude runs the `MessageDisplay` hook for each piece of a message, about ten times a second. The writer is a shell command in the hook config (`LIVE_TEXT_COMMAND`, `live-text.ts`), and `readLiveText` gives the text as `{ id, startedAt, text, final }`. Codex has no such hook.

- **The file is the request.** The hook writes only if the file is there. A reader makes it (`openLiveText`), keeps it while someone looks, and deletes it. With no file the command ends before it reads the payload, in about 1 ms.
- **The payload:** `prompt_id` (the turn), `message_id`, `index`, `delta`, `final`. No field names the log record, so a reader pairs the two by time and text. -> See: [chat-view.md](../app/ui/chat-view.md#live-text)
- **The lines have no order.** Claude runs the hooks of one message at the same time. The reader takes the newest message of the open turn, sorts by `index`, and stops at a gap. A message with no index 0, a broken line, another session and a subagent give nothing.
- Folder 0700, file 0600. Above 1 MB the file is made again, and the message in it has no text.
- A reader that deletes the file between the test and the write of a hook can leave one file with one line. The next start of the app server deletes it.

### Session Lineage (`spawnedBy` / `parentSession`)

Captured once at `start()` before the first state write, derived from the
environment (`src/commands/agent/start.ts#deriveSessionLineage`):

- `YACO_AGENT_HANDLE` present → `spawnedBy="agent"`, `parentSession=<resolved handle>`, or the session that calls when `whoami` finds it; only then `parentCreatedAt` and `parentSessionId` are set. The agent wrapper exports `YACO_AGENT_HANDLE=<this session>` for the provider process, so a child `yaco agent start` launched from inside an agent inherits it. A stale parent handle (parent renamed after launch — process env can't be mutated) is normalized through the `.renamed-*` breadcrumb chain via `resolveRenamedHandle()`.
- `YACO_AGENT_SPAWNED_BY=user:web` (set by the app server in the spawned child env) → `spawnedBy="user:web"`. The wrapper clears this marker before launching the provider so it never leaks into child sessions. `yaco schedule` sets `schedule` in the same way.
- the caller is [an agent that the user started](#sessions-of-the-user-pane), which has no `YACO_AGENT_HANDLE` → `spawnedBy="agent"`, `parentSession=<it>`;
- otherwise → `spawnedBy="user:terminal"`.

`spawnedBy` never changes after start. `parentSession` follows a rename of the parent, and
`parentCreatedAt` and `parentSessionId` follow its `/clear` and its move to a background job. Legacy state files
predating this field omit it (treated as unknown). Children are derived by
scanning live sessions for `parentSession === handle`; no `childSessions` field
is persisted.

### Guarantees

- **Atomic writes** — temp file + rename; readers never see partial JSON
- **File existence** = yaco-managed session record exists
- **File absence** = session cleaned up (or never existed)
- **Status transitions**: `starting→idle`, `starting→processing`, `idle↔processing`, `→blocked`, `→crashed` (terminal tombstone)
- **Handle consistency** — `handle` in file content always matches filename
- **sessionId** is never `""` after a successful `yaco agent start --json` completes

### Crash contract (fail-closed `crashed` tombstone)

A non-zero **agent** exit must be observable and cannot be erased before the app
sees it. The wrapper's `EXIT` trap captures `ec=$?` and branches:

- exit 0, or a **generation-matching** kill sentinel present → delete state (clean
  exit / intentional `yaco agent kill`).
- non-zero, no matching sentinel → `"$YACO_BIN" agent mark-crashed <handle> --exit
  <ec> --created-at <ts>`; if the binary can't run, an inline `crash_fallback`
  shell rewrite writes the same crash invariant set (`status:"crashed"`,
  `exitCode`, `statusEnteredAt`, drop `blockReason`, preserve `createdAt`) so it
  derives the **same** generation as `mark-crashed`. `$YACO_BIN` is an absolute
  path exported at start, so the crash path never depends on the dying shell's
  `PATH`.

`yaco agent mark-crashed` (`mark-crashed.ts`) is generation-guarded: it no-ops
when the state file is gone, `createdAt` no longer matches (handle reused), or a
generation-matching kill sentinel exists. Otherwise `setStatus(state,"crashed")`
+ `exitCode` + fresh `statusEnteredAt`.

The **exit report** (`.exit-<handle>`) rides the same branch: before
`mark-crashed`, the trap captures its pane and writes `createdAt`, the exit code,
and up to 40 lines of what the provider printed. Same generation guard —
`readExitReport` returns null for any other `createdAt` — and `deleteState`
removes it with the handle's other breadcrumbs. It exists because a bootstrap
death otherwise has no channel at all: the pane is gone before anyone outside can
read it. -> See: [lifecycle.md](lifecycle.md#sequence-diagram-5-wrapper-exit--handle-reuse-guard)

The **kill sentinel** (`kill-sentinel.ts`, mirrored by the wrapper's
`kill_sentinel_matches` shell helper): `kill.ts` drops `.killing-<handle>` holding
the generation's `createdAt` before `killSession`, in `try { … } finally { remove
}`. Both the trap's clean-delete branch and `mark-crashed` honor it **only** on a
`createdAt` match, so a stale sentinel from a crashed CLI cannot suppress a future
same-handle crash.

A wrapper from before the last change of `agent-wrapper.sh` can delete the state of a
new session with its name. For a session that is older than the installed wrapper file,
`kill` returns after that wrapper process ended (3 s at most).

GC/restart never erase a crash tombstone: `resolveDetail` short-circuits
`{ dead:false, persist:null }` for `status === "crashed"` (so `list --reconcile`
does not delete it), and `reclaimRequestedHandleIfDead` skips a `crashed`
tombstone (a same-handle `start` gets a collision-suffixed handle). Only an
explicit `yaco agent kill` clears it. **SIGKILL of the wrapper itself** (power
loss, OOM) skips the trap → state is later GC'd as today (the acknowledged
unsolvable edge).

### Limitations (not bugs — understood trade-offs)

- State file exists before tmux session is live (written at start before `createSession`)
- File may persist after session death (EXIT trap is best-effort, SIGKILL skips it)
- `pid` may be 0 during first ~3 seconds of bootstrap

### Allowed uses by downstream consumers

- `fs.watch` invalidation trigger
- Project routing (sessionPath)
- **Direct reads for UI session list** — state files are kept accurate by hooks (real-time) and the background reconcile loop (`yaco agent list --reconcile`). Direct reads are themselves pure; downstream consumers can trust status without running their own reconciliation.

### Not allowed

- External deletion or mutation of state files
- Correctness-sensitive lifecycle decisions based only on raw file contents

## 2. Runtime Contract — CLI JSON

The authoritative runtime view. This is the **single source of runtime truth**. Read commands (`list`, `status`) resolve status read-only; the `--reconcile` variants additionally persist corrections and GC dead sessions.

### `yaco agent start <provider> [yaco-flags] [-- ...passthrough] --json`

- Waits until the session is ready, 30 s at most (Codex: then again for the `/rename`), and throws when the session died
- Returns a single session JSON object. Its status is `idle` or `processing` as a rule, `blocked` when a dialog waits for the user, and `starting` when the time ran out. `pid` is 0 when no agent process was found; `sessionId` is never empty (resolved id, requested resume id, or the pending sentinel)
- On bootstrap death, exits non-zero (no phantom state)
- `--json` binds only before `--`. `--name`, `--wait` and `--timeout-ms` bind at any place. All other tokens go to the provider CLI as they are

### `yaco agent list [--all] [--path <path>] [--children [<handle>]] [--reconcile] --json`

- Collection view of live sessions. Default scope is the cwd subtree; `--all` spans every project; `--path <path>` scopes to an explicit subtree. `--all` and `--path` are mutually exclusive — passing both exits non-zero (`USAGE`).
- **Default is a PURE READ.** It resolves each session read-only (`resolveSession`): liveness check (for the dead/visible verdict only), state read, capture-based status refinement **for display**, and in-memory metadata backfill. It **never** deletes a state file and **never** persists a status/backfill correction. Confirmed-dead sessions are filtered out of the returned rows, but their files are left untouched.
- **`--reconcile` is the single mutation point.** Only this path performs side effects: it moves lost sessions to `.lost/` ([lifecycle.md](lifecycle.md#lost-sessions)), GCs confirmed-dead tombstones (`deleteState`), cleans orphan breadcrumbs and running tools, and persists stale-status / metadata corrections (`writeState`) via `reconcileSession`. A `crashed` tombstone is **never** GC'd here — `resolveDetail` short-circuits it as dead-but-retained so the app can observe the crash. The app server's 60s session-reconciler loop is the intended caller; everything else (UI display reads, polling) uses the pure default.
- **GC is socket-safe.** tmux answers for one socket only and yaco pins none, so a `list` whose `$TMUX` points at the wrong tmux server would see every live session as "dead". Even under `--reconcile`, deletion is gated on `confirmedDead()` = tmux reports gone **AND** the recorded PID is not running (`isProcessAlive`, a socket-independent `process.kill(pid, 0)` probe). A live process is never GC'd, regardless of which socket the caller can see. The pure default never deletes at all.
- Returns an array of `AgentSessionRow` (not raw state): each row adds the resolved `project`/`projectPath` (longest-prefix match against the project registry; basename fallback for unregistered paths) to the session fields, and passes through valid `spawnedBy`/`parentSession`. Text mode renders a `name  status  project  NN% left` table; a `blocked` row ends with what it asks (`blockReason` and `notice`), and `status` has it in the line `asks:`. With `--all` the text also has each tmux session that is neither an agent nor a shell of the app, as `not managed`; `--json` does not, so each of its rows is an agent.
- **`contextLeft`** is the percent of the context that is left, the same number as `tokens.left` of the chat ([providers.md](providers.md#session-state)). It is absent when the log does not say it: before the first answer, after a compact until the next one, and for Claude without a window in the settings. `list --reconcile` does not read it.
- **`--children [<handle>]`** has the sessions that this one started (`isParentOf`), in each folder; without a handle, those of the calling agent. It excludes the other flags. An idle row also has `background`, the count of [what still runs](#background-work): `{}` is nothing, and it is absent when nobody knows (Codex). The text shows the time in the status, `contextLeft`, `background` ("nothing runs" for `{}`) and the first 200 characters of `notice`.
- **Row order is ascending by `name`** and is part of the contract, not an accident of the directory read. -> See: [architecture.md#read-ordering](architecture.md#read-ordering).
- Projection is the pure `toSessionRow` helper exported from `yaco-cli/core/agent` and shared with the app server's hot state-file reads. The resolvers (`resolveSession`/`reconcileSession`) are **not** exported from the core package — they stay CLI-only so the app never pulls liveness/GC into its hot read path.

### `yaco agent status [<handle> [--reconcile]] --json`

- Single-session view. **Default is a PURE READ** (`resolveSession`): same read-only resolution as `list`, no writes, no deletes. Without an argument it is `yaco agent list`; an empty handle, or `--reconcile` alone, is `USAGE`. An absent or confirmed-dead session exits non-zero (`NOT_FOUND`) **without deleting** — the `--json` failure envelope is `{ok:false,error:{code:"NOT_FOUND"}}`, never `{ok:true,data:{error:"not found"}}`.
- `--reconcile` mirrors `list --reconcile`: it persists a stale-status / backfill correction and GCs a confirmed-dead tombstone. Default `status` is pure; reach for `--reconcile` only when a single-session correction must be written.
- `contextLeft` is as in `list`, also with `--reconcile`.
- `prompt`, only of a `blocked` session: what it asks, with the `id`, the questions and options or the permission request, and `answerable`. It is the same read as in the app ([prompts.md](prompts.md#which-prompt)), and has what `yaco agent answer` needs. Absent when the screen cannot be read; with a record that cannot be read, `answerable` is false and `reason` says why. Text mode has only the line `asks`.

### `yaco agent capture <handle>`

- **Dual-mode** — text mode writes the raw pane buffer to stdout (no JSON wrap); `--json` mode wraps as `{ ok:true, data:{ text:"..." } }`
- `capture` is a diagnostic snapshot only — `--wait` is rejected (`USAGE`). Use `yaco agent wait` for turn completion.

### Wait for an idle session

`yaco agent wait <handle>` (or with `--idle`) returns when the session does not work any more, at once when that is
so already. The result is `{ handle, provider, outcome, text, background? }`; text mode prints `text`.
It reads the state file each 0.5 s, and tmux when the state is not `processing` or is stale.

| The session | The wait |
|---|---|
| is `idle` | `final` with the answer of the last turn. `none` with an empty `text` when that turn has none: an interrupt, an error, no prompt yet. An older answer is never given for it |
| is `idle` for a moment, before a message that waited | goes on: `idle` counts after 2 s, and after 10 s without an answer since `createdAt`, because a new or resumed session is idle before its first prompt. The time counts from `statusEnteredAt` |
| asks a question | `question` with the text and the options |
| waits for a permission or a trust review | `CONFLICT` with what it asks |
| is at a startup screen | goes on while it starts; `CONFLICT` with the text of an unknown screen ([lifecycle.md](lifecycle.md#unknown-startup-screens)) |
| runs a subagent in the background (Claude) | goes on: the end of it starts a turn. When it is not known what runs, as after a `/clear`, the wait returns |
| runs a shell or a monitor in the background (Claude) | returns, with the count in `background`: a server never ends. The end of a shell can start a turn |
| stopped at the usage limit | `RATE_LIMIT` with the text of the provider, `details.reason` is `TURN_FAILED` |
| crashed or ended | `NOT_FOUND`, `details.reason` is `CRASHED` or `ENDED` |
| is renamed | goes on with it |
| works longer than `--timeout-ms` (30 min) | `TIMEOUT` |

A command of the TUI (`/compact`, `/rename`) is no turn, so the answer before it stays the last one.
`--from-start` and `--cursor` follow the log to the next final answer or question, and see no permission.
A turn without an answer, which no other turn follows for 5 s, ends the wait too: after an error of
the provider with `RATE_LIMIT` or `IO`, its text and `details.reason` `TURN_FAILED`; after an
interrupt with `CONFLICT` and `TURN_INTERRUPTED`; after a turn of Codex without a text with `CONFLICT`,
which has the plan when Codex waits for its approval, else `TURN_SILENT`.
`--from-start` gives the first answer of a new session. It refuses with `CONFLICT` when that answer was old
already as the wait began: a turn or the result of a call came after it, or the session was resumed.
When Claude [moves the conversation](#a-conversation-in-the-background) during a wait, the wait goes on
in the new log, after the records that were copied to it. It does not follow the session to another
conversation (`/new`, `/clear`, `/resume`): when no message came to the log of the wait and the
session has another conversation, it fails with `CONFLICT`.

`send --wait` and `start --wait` begin at the end of the log when they know it. Else they read from its
start and take only an answer from after the command began: `codex resume --last` gives a session whose
old log is known only at its first prompt. With a name in place of an id, `start --wait` is `NOT_FOUND`.
`start codex --wait` with `fork` is `USAGE` and starts nothing: Codex can write the old answers again with
the time of now. Start it without a prompt, then `send --wait`.

### `yaco agent send`, `rename`, `kill`

- Mutation APIs, handle-global
- Do not require workflow to resolve project path
- `send --image <path>` attaches an image file and can repeat; the message can then be empty. It refuses as `--if-ready` does, so an image never answers a dialog. -> See: [providers.md](providers.md#images)
- `send --stdin` reads the message from process.stdin (mutually exclusive with an inline message)
- `send` writes an **optimistic `processing` hint** (via `setStatus`) before keystrokes reach the pane, so `list`/`status` don't flash a pre-send `idle`/blocked buffer; the hook remains authoritative and overwrites it. The flip applies **only** to `idle` and to a `blocked(question)` with no open [prompt record](prompts.md#records) — sending text *is* answering the question, so its `blockReason` clears. With a record, the hook decides: one message can answer only the first of several questions. It deliberately leaves `blocked(permission)` and `blocked(trust)` untouched (text neither grants a permission nor approves a trust screen — flipping them would hide a real "needs you" state; they clear only via a real hook / startup transition). When the send fails, the status, its reason and its `notice` return, unless a hook or another session wrote a newer status. A message that starts with `/` or `!` gets no hint before its Enter, because most commands of a TUI start no turn and no hook would end it: `send` then waits for a hook, and after 1.5 s writes `processing` when the screen shows work. `/compact` and the prompt of a schedule keep the early hint. A command that Codex does not know comes back into its box: `send` deletes it there and ends with CONFLICT.
- `send --scheduled` is for `yaco schedule`: the message is marked as from `yaco-schedule`, and any session that is not `idle` refuses it.
- `send` passes the [send guard](#send-guard), and refuses with `CONFLICT` while the input box holds typed text: the paste would join it. With `--if-ready` it also refuses each session that is not `idle` or `processing`; without it, a message to a `blocked` session skips the guard and can answer a question.
- `send --draft` pastes the text into the empty input box and sends no Enter: the user finishes it. The status does not change. It does nothing when the box already starts with this text.
- `send` from inside an agent session [names its sender](providers.md#messages-between-agents). It finds the sender as `whoami` does. No mark: a slash command, which works only as the first thing in the box; an answer to a dialog; and a send of the app, which sets `YACO_AGENT_SPAWNED_BY=user:web`.
- An agent answers the dialog of its own child only (`parentSession` with the same `parentCreatedAt`, or the same `parentSessionId` when the parent was started again in its conversation; `projection.ts#isParentOf`, also for `ask-parent` and the tree in the app). To any other `blocked` session its send is a `CONFLICT`: a report would answer a question that is for the user. So the user must answer when the parent was started again in a new conversation or under another name, when the child has no `parentCreatedAt`, or when a newer live session holds the Codex thread of the parent.
- `rename` is authoritative for the session state/tmux rename, including while the agent status is `processing`. It waits for a send that is at work under either name (`LOCK` after 30 s), then best-effort rewrites handle references (child `parentSession`, task `agents`); failures return in `data.warnings`. Provider-native `/rename` title sync is input-empty gated and may be queued by a detached helper when user text already occupies the input prompt. -> See: [lifecycle.md](lifecycle.md#rename-link-integrity)

### `yaco agent answer`

- `yaco agent answer <name> --stdin [--json]` answers the question or permission request that the terminal shows, by the id of its [prompt record](prompts.md). An agent answers only for its own child, by the rule of `send` above; the user answers each session, in a terminal and in the app. -> See: [prompts.md](prompts.md#answer)

### `yaco agent continue`

`yaco agent continue <name>... | --all [--json]` goes on with sessions that stopped at the usage limit (`idleReason: "limit"`) → `{continued: [handle]}`. A name that is gone or not stopped goes to `failed`. `--all` takes each stopped session of the machine, and only the user can do that; an agent can name its own children (the rule of `answer`).

1. Claude shows a menu at the limit (`/rate-limit-options`), and one of its rows switches to paid credits. When the screen is exactly this menu (`providers/limit-menu.ts`), one Escape closes it. No other key goes to it, and no key goes to any other dialog.
2. After 2 s, a session that works again gets nothing: Claude starts by itself when results of its background work wait.
3. Each other one gets one message through the [send guard](#send-guard), marked as from `yaco-app`, or from the agent that calls. It is no message of the user, so `userAt` stays.

One that fails does not stop the others: `CONFLICT` with `{continued, failed: [{handle, error}]}`. A session that was restored from its log has no reason any more, so `--all` leaves it out. Too early is harmless: the session stops again with the same reason. When the reset is near, Claude shows no menu and goes on by itself at that time.

### `yaco agent take-back`

- `yaco agent take-back <name> --stdin` (Claude only: a blank line ends the box of Codex, so its text is never surely known) empties the input box when it holds exactly the text on stdin, each space of it too, line by line with Ctrl+U, and never presses Enter. The prompt of a turn that was stopped before its first output is there again, and no hook tells that this turn is over: so the session is idle after it, with `idleReason: interrupted`. Any other text, or a dialog, gets no key and a CONFLICT.
- `--waiting` first presses Up, which brings all messages that wait into the box. It does so only when the queue in the log (`queue-operation`) is exactly that text, and the box is empty and offers it. The turn goes on. Claude can take the messages just before the key, and the key then brings a copy from its history. So the log must say that they came back (`popAll`). When it says that all left another way, the command empties the box of the copy and gives a CONFLICT. When it says neither for 3 s, or that only some came back, the box stays as it is and the error is a TIMEOUT with `unknown`. After they came back, each problem with the box, such as a dialog, is that error too: the messages are out of the queue, and only the terminal has them.

### `yaco agent interrupt`

- `yaco agent interrupt <name> [--json]` presses one Escape to stop the current turn → `{interrupted: true, ended}`. An Escape in a dialog denies it, so it passes the [send guard](#send-guard). A session that is not `processing` gets no key: `{interrupted: false, ended: false}`, exit 0. No hook follows an Escape, so the command reads the log behind the place where it ended before the key (`stopped-turn.ts`). The end is there after 0.1 to 0.5 s. When a second look 0.3 s later finds no newer turn, no work on the screen and the same turn in the state, the session is `idle` with `idleReason: interrupted`, and `ended` is true. `ended` is false for a prompt that came back without output (at once), when a message that waited begins, for a `/compact` of Claude, when the log says nothing for 1.5 s, and when a look after the key fails (the reason is on stderr, the Stop is good): then reconcile corrects the status. The command holds the send lock, so a send that comes meanwhile starts from `idle` and shows `processing` at once. An Escape in the terminal is only seen by reconcile. When the turn is over and only a subagent of Claude works in the background, no key goes out, and the CONFLICT says how the terminal stops it: an Escape does not reach it, and a second one opens the rewind dialog.

### Send guard

The status does not say what is on the screen. With two subagents that ask at once, the answer to the first sets `processing`, and a `Stop` of the main agent sets `idle`, while the second dialog is open. An Enter then approves it. `core/agent/guarded-input.ts` is the one gate for `send`, `interrupt` and the slash commands of `start` and `rename`:

- **One writer.** All of them hold the lock `.send-<handle>.lock.d` in the sessions directory from the first look to the last key. The next one waits up to 30 s for it, then `LOCK`.
- **`assertInputOpen` before each paste and before the Enter** (or the Escape). It reads the screen, then the state: the [input box](providers.md#input-box) is open, the status is one that the caller accepts, and `createdAt` is that of the session that had the name before the wait for the lock. Before the first paste the box is also empty, of image marks too. Else `CONFLICT`. It looks again for up to 1.5 s, because a repaint can hide the box. The first look before a paste comes from the same start of tmux as the load of its text, and after it.
- **Each paste must show before the next key.** Claude takes a paste in after 15 to 60 ms. An Enter or a paste that comes earlier overtakes it: the message then arrives with its first line only, or without a part. So after a paste the look also needs [the whole text so far](providers.md#input-box) in the box, for up to 10 s, else `CONFLICT` without an Enter. A draft that pushed the upper rule of Claude off a short pane counts as an open box when its end is right.
- **"Sent" means that the box let the text go.** After the Enter, `send` waits up to 5 s for that (`start` and `rename` do not: Codex holds their command until the turn ends), else `CONFLICT`: the text is still in the box. It does not read the log of the provider. An answer to a dialog (a plain `send` to a `blocked` session) has neither check: its screen has no box.
- **Images.** Each path of `send --image` is a paste behind the same look. After a path, the look also needs the mark of that image, and waits for it for up to 20 s. A look without the box, or with a status that is not accepted, stops the send at once, also when the dialog closes again: in 1,900 looks at both providers no repaint hid the box during this wait. The look that finds the mark is the look that allows the next key. -> See: [providers.md](providers.md#images)
- **A slash command never fails for this**: a detached helper tries again for up to 5 minutes.
- A refusal after the first paste leaves text in the terminal, and its message says so. `send` does not take it out: when it stops halfway, the box does not surely hold exactly that text. Do not type the rest by hand.

A dialog that opens between the last look and the key (about 10-25 ms) still gets that key. tmux cannot look and press in one step.

### State lock

`.state-<handle>.lock.d` in the sessions directory covers "read the state and the [prompt records](prompts.md#records), change them, write both". `withStateLock` and `updateState` (`session-state.ts`) are the way in for each writer: hooks, `send`, `answer`, `start`, `rename`, `kill`, `mark-crashed` and reconcile.

- `updateState` compares `createdAt` inside the lock, so a writer never reaches a later session with the same name. A hook that waited for a rename finds its session under the new name (`followSession`).
- Nothing waits inside it: the pause of `Stop`, the log read and tmux come before. A writer that also needs the send lock takes that one first. `rename` takes the locks of both names in alphabetical order.
- A hook that does not get it within 2 s writes nothing.
- `start` holds the send lock of the name that it takes, also one with a suffix, until its tmux session exists. It also holds that lock for each look at a startup dialog and its keys. A cleanup keeps a state with no process for 10 s, because its start can be at work.
- The fallback of the wrapper, and its deletion of the state after a clean exit, are shell and do not take the lock.

### `yaco agent hooks install`

- Idempotent: writes `${YACO_HOME}/agent-wrapper.sh`, merges yaco entries into `~/.claude/settings.json` + `~/.codex/hooks.json`. Existing yaco entries are overwritten in place when their command drifts; unrelated user entries are preserved.

### `yaco agent hook-event <EventName>`

- Provider hook entry point (not for direct user invocation). Reads JSON from stdin, applies `applyHookEvent` to the live session's state file. `Stop`/`StopFailure` events go through a 120 ms debounce window.
- **Which session the event belongs to** is resolved by `resolveWhoamiMatch` — the same resolver `agent whoami` uses: the session that holds the payload `session_id` (not a `crashed` tombstone; of two holders the one in the pane of its own process, else the newest), then the calling process: its own pane (`$TMUX_PANE`), its provider session-id env, its ancestor PIDs. For a hook with an id that no session holds, the environment is no evidence: the `pid` of the state must be an ancestor, or, when that process does not run, the process of the pane. It is only ever a handle that owns a live state file. No match → the event is dropped, or it [makes the state](#sessions-of-the-user-pane) of an agent that the user started. The process steps serve an id that no session holds yet; [which of them a session follows](#another-thread) is below. They do not apply to a hook that runs under a Codex app-server (the shared daemon): its environment and its ancestors name the session that started the daemon, so an unowned id changes nothing there, and nothing when its ancestors cannot all be read. The hook configs are installed **globally** (`~/.claude/settings.json`, `~/.codex/hooks.json`), so this entry point runs for every provider process on the machine, including ones yaco never started and ones outside tmux; the identity must come from the payload or the calling process, never from ambient tmux state. Asking tmux for "the current session" with no target does not have that property — outside tmux it answers with the server's most-recently-active session, which applies a foreign process's `Stop` notice and `SessionStart` session id to an unrelated live agent. -> See: [lifecycle.md](lifecycle.md), [providers.md](providers.md#hook-availability)

#### Another thread

One provider process can run more than one thread, each with its own `session_id`. An event with an id that no session holds changes nothing: not the status, the prompt records, the running tools or the turn. There is one exception, a thread that the user opened (`/new`, `/clear`, `/resume`, a fork). The session takes its id at a `SessionStart` or a `UserPromptSubmit` that has all of these:

| Condition | What it keeps out |
|---|---|
| no `agent_id` | a subagent |
| `transcript_path` is not `null` | the memory job of Codex, a title thread, a temporary side chat: they have no log. Codex makes the log of each other thread before its first hook |
| the start of the log does not have `"attached_thread":true` | a side chat of Codex (`/side`) |
| the `pid` of the state is an ancestor of the hook; when that process does not run, the process of the pane | an agent that left the pane (`nohup codex exec &`): it keeps `TMUX_PANE`; an agent in a second pane of the session |
| only one provider executable in the ancestors of the hook; a launcher with the same name and arguments does not count | an agent that the agent runs (`codex exec`, `claude -p`), except under another program name |

A prompt is enough, because Codex sends no second `SessionStart` when the user goes back to a thread. So a session with a wrong id corrects itself at the next prompt. Until then, all events of a thread that it does not follow are dropped: when both start hooks of a new thread are lost, and when the user goes back to a thread that still runs (`/agents` in Codex) and only watches it. Claude has one id at a time: `/btw`, `/compact` and subagents use that of the session, and a new id begins with a `SessionStart`.

#### A conversation in the background

Left at an empty prompt of Claude opens its agents view and moves the conversation to a job of `claude daemon`. A worker of the daemon goes on with it under a new session id, and the process in the pane only shows it. The hooks of that worker have no `TMUX_PANE`, several `claude` processes above them, and `YACO_AGENT_HANDLE` of the session that started the daemon, so the steps above find nothing. Claude itself names the job (`claude-job.ts`):

```
~/.claude/sessions/<pid of the state>.json    parkedJobId
~/.claude/jobs/<parkedJobId>/state.json       resumeSessionId: the conversation now, also after a /clear or /resume in the job
```

- A hook with exactly that `resumeSessionId` moves the session to it, at any event but the `SessionStart` of the `fork`: the new log comes with the first prompt, and until then the old one is shown. Claude makes that log after the hook of the prompt, so Chat reads the old one (`movedFrom`) while the new one is missing. An agent that runs in the job has another id, so it changes nothing.
- Reconcile does the same when the new log is there and its hooks were lost.
- The new log starts at the last compaction. What is before it stays in the old log, which has a row of its own in the history.
- `kill` runs `claude stop <parkedJobId>`, because the daemon goes on without the pane, but not when another session shows the same job: then `claude stop <id>` ends it. The conversation can be resumed. When the agent ends in another way, its job goes on.
- In the agents view a `send` is a `CONFLICT`: its box starts a new agent.
- A session that is resumed while its job still runs is only attached to it, and has no `parkedJobId`. Its events arrive, but it does not follow a `/clear`.

A dialog of a side chat (`/side`) gives no block and no notification: it is on the screen of the user, who writes there.

## Persisted ≈ Runtime

State files are kept in sync with runtime status through two mechanisms:

1. **Hooks (real-time)** — provider hooks fire on `UserPromptSubmit` (→processing), `Stop`/`StopFailure` (→idle), `SessionStart` (→idle, guarded). The hook handler (`applyHookEvent`) also drives the `blocked` status via `setStatus`: a `PreToolUse` on a question tool (`QUESTION_TOOLS = {AskUserQuestion, request_user_input}`) → `blocked(question)`, its `PostToolUse`/`PostToolUseFailure` → processing (answer received, cancelled, or failed); `PermissionRequest` → `blocked(question)` when its `tool_name` is a question tool, else `blocked(permission)`; `Notification(permission_prompt)` → `blocked(permission)` **unless already `blocked(question)`**. The last two guards exist because Claude fires `PermissionRequest`+`Notification(permission_prompt)` for `AskUserQuestion` too (the notification has no `tool_name`); both must classify as a question, never downgrade it to permission. `blocked` is cleared by the next processing/idle event, but not while an agent of the session has an open [prompt record](prompts.md#records). A `crashed` state takes no event. The `SessionStart` guard is widened: it clears `starting`/`idle`/`blocked(trust)` → idle but never clobbers the status of a mid-session-active state (`processing` or `blocked(permission|question)`). In such a state it can still change `sessionId`: a Codex thread opened by `/new` names itself at its first prompt, after `agent send` has set `processing`. -> See: [Another thread](#another-thread) Updates are near-instant.
2. **Reconcile correction (background)** — the app server runs `yaco agent list --reconcile --all --json` on an adaptive loop: 60s while idle, ~8s while a session is `processing`, `starting`, or `blocked` at an unknown startup screen. When the reconcile pass detects a stale active state file, it writes the correction to disk and GCs confirmed-dead tombstones. Apart from this loop, only `--reconcile`, the waits (an unknown startup screen) and `start` (a dead session with the name that it needs) do this. Default `list` and `status` never write.

Resolution splits into a pure read and a mutating wrapper:

- **`resolveSession` (pure)** — backs `list` (default), `status`, `whoami`, and every polling caller. It resolves the current runtime status for **display** without ever writing or deleting:
  1. **Liveness check** — is the tmux session alive? A session counts as confirmed-dead only when `confirmedDead()` holds (tmux says gone **and** the recorded PID is not running); a wrong-socket tmux reading alone never marks a live session dead. Confirmed-dead sessions resolve to `null` (filtered from views) but their files are **not** touched.
  2. **State file read** — get persisted status.
  3. **Staleness check** — `processing` and `blocked` recheck after ~15s; `starting` keeps the 5min startup threshold. Before that, a `starting` session older than 60 s that an [unknown screen](lifecycle.md#unknown-startup-screens) holds resolves to `blocked` with no `blockReason`.
  4. **Dialog on the screen** — a stale `processing` session whose screen is still becomes `blocked` when it shows a dialog that [no hook reported](prompts.md#a-dialog-without-a-hook).
  5. **Transcript classifier** — else stale `processing` reads the provider transcript tail first: Claude recognizes assistant `end_turn` / `tool_use` and the user interrupt marker (`[Request interrupted by user…]`); Codex recognizes `task_complete`, `task_started`, and `turn_aborted(reason:"interrupted")`. A failed turn, such as one at the usage limit, is idle in both, with the error as `notice`. A transcript idle does not end `processing` while the screen shows a busy indicator: Claude logs a manual `/compact` only at its end. Interrupt-derived idles persist `idleReason:"interrupted"` so the app suppresses the `session_idle` notification. Stale `blocked(permission|question)`, and `blocked` with no reason, clears only when two looks, 300 ms apart, show an open input box; the transcript then says `idle` or `processing`. `blocked(trust)` is never cleared by transcript or PTY fallback.
  6. **Capture fallback** — when transcript classification is unavailable, stale `processing`/`starting` captures pane output and detects idle/processing from prompt patterns and busy indicators (display only). This path can derive **only `idle`/`processing`**, so the correction also strips any stale `blockReason`/`idleReason` carried by the old state file.
  7. **Metadata backfill** — resolve PID and sessionId from the process tree, in memory only.
- **`reconcileSession` (mutating)** — backs `list --reconcile` / `status --reconcile`. It runs the pure resolver, then **persists** any stale-status / backfill correction and **deletes** a confirmed-dead tombstone — except a `crashed` tombstone, which is retained (see Crash contract). The persist trigger fires on **status drift OR `blockReason` drift**, so a stale `blockReason` is dropped on disk even when the corrected status value is unchanged (e.g. stale `processing` + stray reason + busy capture → still `processing`, reason cleared).
- **Race guard** — reconcile captures the state file's mtime/inode before async transcript reads and re-stats immediately before writing. If the stamp changed, it skips the stale write and returns a fresh read, so a new prompt cannot be clobbered by an old interrupt-derived idle correction.

Consumers can read state files directly for both speed and correctness — files are kept accurate by hooks and the background reconcile loop. The pure CLI read commands (`list`, `status`) are equally safe and never mutate; reach for `--reconcile` only when you intend to drive GC + correction.
