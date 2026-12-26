# Architecture

> Last updated: 2026-08-12 (tmux-server-shared-scope)

## Overview

The agent runtime orchestrates coding agents (Claude Code, Codex) via tmux,
exposed through the `yaco agent ...` subcommand surface. Session metadata
lives in `${YACO_HOME:-~/.yaco}/sessions/<handle>.json`, resolved via
`src/lib/core/agent/session-state.ts#stateDir()` (honors
`YACO_AGENT_SESSIONS_DIR` env override, otherwise falls back to
`src/lib/core/paths/yaco-home.ts#sessionsDir()`). Status is tracked via
provider hooks first, then stale-state and capture-pane fallbacks.

## Components

```
src/
  main.ts                              # dispatcher (areas, --json envelope, render); top-level provider shortcut
  package-root.ts                      # the one package-relative expression: shipped assets + "am I the executable"
  commands/
    paths.ts                           # yaco paths
    agent/
      index.ts                         # yaco agent area handler + parseStartArgs (-- passthrough split)
      start.ts                         # start an agent session (returns SessionState)
      send.ts                          # send a message (or stdin) to a running session
      answer.ts                        # answer the question or permission request on the screen
      interrupt.ts                     # stop the current turn
      wait.ts                          # block until a turn completes (reads the provider log)
      capture.ts                       # capture terminal output
      messages.ts, output.ts           # message history; cursor + NDJSON follow of the replies
      history.ts, summaries.ts, providers.ts   # argv adapters over the shared reads
      usage.ts, account.ts             # subscription quota; saved provider logins
      mark-crashed.ts                  # called by the EXIT trap of the wrapper
      rename.ts                        # rename a session handle (input-gated provider title sync)
      kill.ts                          # kill one session or all current-project sessions
      status.ts                        # list sessions and their idle/busy state (supports --json)
      whoami.ts                        # resolve current process to its YACO session handle
      hook-event.ts                    # CLI handler for `yaco agent hook-event <EventName>`
      hooks/install.ts                 # yaco agent hooks install
    project/
      index.ts                         # yaco project area handler (list/current/add/remove/reorder/move dispatch; move-only flag scoping)
      list.ts                          # yaco project list — {projects, projectsFile} envelope
      add.ts                           # yaco project add [<name> [<abs-path>]] — validated registry insert + plan init
      remove.ts                        # yaco project remove <name> — by-name delete, NOT_FOUND when missing
      current.ts                       # yaco project current — cwd → owning project
      reorder.ts                       # yaco project reorder <name>...
      move.ts                          # yaco project move — cwd-metadata rekey after an on-disk path move
  lib/core/agent/
    model.ts                           # SessionState, RuntimeSessionState, HookEvent, PENDING_SESSION_ID, name helpers, ANSI strip
    projection.ts                      # pure state→AgentSessionRow projection (project/projectPath resolve, lineage passthrough)
    index.ts                           # yaco-cli/core/agent barrel — projection, provider catalog, project history (reconcile stays CLI-only)
    providers/                         # typed TuiProvider registry (index, types, claude, codex; idle/hooks/output/project-move capabilities; the read registries)
    session-state.ts                   # state file CRUD; YACO_AGENT_SESSIONS_DIR / sessionsDir() resolver
    session-id.ts                      # by PID: the session file of Claude, the log that Codex writes
    whoami.ts                          # current-agent identity resolver (tmux pane, session env, ancestor pid)
    lifecycle.ts                       # ensureHooks (wrapper install + provider config merge); buildWrappedCommand
    hook-event.ts                      # applyHookEvent + runHookEventForSession + STOP_DEBOUNCE_MS
    tmux.ts                            # tmux operations (sessions, panes, PIDs, OSC responder, theme detection)
    words.ts                           # adjective/noun lists for default handles
scripts/
  agent-wrapper.sh                     # sole shell artifact — installed verbatim to ${YACO_HOME}/agent-wrapper.sh
```

`yaco agent` is the canonical surface. Top-level provider shortcuts
(`yaco claude/codex [args...]`) delegate to `yaco agent start <provider>`;
mid-layer `yaco agent claude ...` is rejected with USAGE (canonical is
`yaco agent start <provider>`).

## Core Abstractions

### Session Lifecycle

1. `start` creates a tmux session named:
   - handle = tmux session name directly (default `<provider>-<adj>-<adj>-<noun>-<6hex>`, or `--name`, with `-2`, `-3`, … when a session has that name)
2. Provider CLI launches immediately inside the detached tmux session (`claude`, `codex`)
3. Managed sessions apply tmux runtime options (`status off`, `allow-passthrough on`, `window-size latest`, `mouse on`, and `focus-events on` [from tmux 3.8](#what-ends-the-tmux-server)) and append RGB terminal features
4. `waitForReady()` is **hook-first**: it polls the state file and returns immediately when the status is no longer `starting`. The pane is only inspected as a fallback — to auto-accept the trust dialog, to handle Codex's "Hooks need review" re-trust prompt when the hook command changes, and to detect a stable idle prompt for hook-less or hook-broken sessions. Startup interstitials are one-shot per start, but for those with a `retryMs` ([lifecycle.md](lifecycle.md#startup-trust-gating-codex-hooks-review)), and adapters can suppress a matched dialog when a later provider prompt appears after it in the captured pane, preventing stale scrollback from sending review/trust keys into a live composer. On success, `start()` syncs the latest state file: only `starting→idle` transitions are applied; a hook-written `processing` is never downgraded. PID and sessionId are persisted (`resolved` > `pending` > `empty`) so status does not depend on hook timing. If the session dies during bootstrap, `start()` throws instead of returning phantom state.
5. For Codex starts, the agent runtime syncs the provider title by enqueueing `/rename <handle>` after bootstrap readiness. Readiness still handles trust/hooks-review prompts and may be `processing`; title sync is best-effort and does not wait for the turn to end. `start` then waits until Codex writes the name to its `session_index.jsonl`, or, without that line, until the composer stays empty for 1 s. It answers a startup dialog that opens meanwhile: Codex draws its composer before it can run input, holds an early Enter ("Waiting for startup"), and appends later text to the held line. So a `send` directly after `start` is its own turn. Slash commands are still sent only when the rendered input prompt is empty; busy composer states queue a detached helper that waits for the prompt to clear before submitting. Both fresh starts and resume+name follow the same `/rename` path.
6. `yaco agent wait` (and the `start --wait` / `send --wait` wrappers) follows the provider JSONL log to the final-answer line to know when the agent is done
7. `kill` uses three-state liveness (`checkSessionAlive`): kills live sessions, cleans up dead state, and refuses on uncertainty (preserves state file). `kill --if-unused` refuses a session that is not idle, is open in a terminal or has a message of the user (`CONFLICT`). `kill --all` kills the sessions at or below the current folder. It goes on after one that it cannot kill (uncertain, busy or replaced), then fails with `CONFLICT`; `error.details` is `{killed, notKilled: [{handle, error}]}`.

**Resume (`--resume <id>` or `resume <id>`):** Resumes an existing agent conversation. Both flag form (`--resume <id>`) and positional subcommand form (`resume <id>` as the leading arg) are recognized and canonicalized per provider: Claude gets `--resume <id>` (flag), Codex gets `resume <id>` (subcommand). The `sessionId` is written to the state file immediately (no polling needed).

**Dead-handle reclaim:** Before name resolution, `start()` checks if the requested handle has a stale state file for a dead session (`checkSessionAlive === false`). If so, it deletes the stale file, preventing the user from getting `worker-2` when `worker` is actually available.

**Send optimistic hint:** `send()` writes `status=processing` to the state file before `sendKeys`, so `agent list` / `status` don't show a stale pre-send idle buffer. A command of Codex that is known to start no turn (`/clear`, `/model`) writes none: no hook would end it. The hook remains authority and will overwrite. On sendKeys failure, the hint is reverted only if the session is still alive and the state file hasn't been replaced.

**Input delivery:** `sendKeys()` pastes the text in parts of at most two lines and 500 characters (bracketed paste, `paste-buffer -p`), because Claude folds a larger paste into a block. The next part waits until the box [shows the one before](state-contract.md#send-guard). Then it sends a real `Enter`. The caller can check the screen before each paste and before the Enter. One start of tmux pastes a part, loads the next one and gives the screen for its check, so a message takes one start for each part. Text newlines stay part of the message; submission is always the final `Enter`. This avoids Codex slash-command autocomplete consuming partial input before the submit key arrives.

**Internal slash commands:** provider-title sync (`/rename <handle>`) uses
`sendKeysWhenInputEmpty()` in `guarded-input.ts`. If the input box is open and empty,
the command is sent immediately; else YACO queues a detached `_send-when-input-empty`
helper, so the caller can return while the command waits for a safe prompt. The helper takes only a
slash command: any other text would arrive without the mark of its sender.

**Send guard:** no key goes to a session without a look at its screen, under one lock.
-> See: [state-contract.md](state-contract.md#send-guard)

### Status Detection

Three-layer approach, in priority order. All read paths (`status`, `agent list`) use the pure `resolveSession(handle)` in `commands/agent/status.ts`; only `--reconcile` uses `reconcileSession`, which writes.

1. **Hook-based (primary)**: Claude Code (12 events, and `MessageDisplay` for the [live text](state-contract.md#live-text)) and Codex (8 events) fire lifecycle hooks (SessionStart, UserPromptSubmit, Stop/StopFailure, PreToolUse/PostToolUse/PostToolUseFailure, PermissionRequest, Notification, PreCompact/PostCompact, SessionEnd — provider availability varies, see [providers.md](providers.md#hook-availability)). Provider configs point at `<absolute-yaco-executable> agent hook-event <EventName>`. The handler reads the event JSON from stdin, identifies the session via `resolveWhoamiMatch` (owner of the payload `session_id` → own pane `$TMUX_PANE` → provider session-id env → ancestor PIDs, and only ever a handle that owns a live state file; no match → the event is dropped; under a shared Codex app-server only the payload id counts), then runs `runHookEventForSession`, which applies `applyHookEvent` to compute the next state and writes via the same atomic temp-file-rename writer. Identity must come from the payload or the calling process rather than from ambient tmux state: those configs are installed **globally**, so this entry point runs for every provider process on the machine, and an untargeted `tmux display-message -p '#{session_name}'` answers even outside tmux — with the server's most-recently-active session, which applies a foreign process's event to an unrelated live agent. -> See: [state-contract.md](state-contract.md#yaco-agent-hook-event-eventname) **Note:** Codex lacks `SessionEnd` and `StopFailure` hooks — see exit-trap wrapper below. **Context reset safety:** `SessionEnd` sets status to `idle` (not delete), because Claude fires `SessionEnd` → `SessionStart` on context window resets while the process is still alive. Actual file deletion happens only via the wrapper EXIT trap.

   **Stop debounce.** `Stop`/`StopFailure` events go through a 120 ms re-check window: read state, sleep, re-read; if the file mutated during the pause, a fresher event (typically the next turn's `UserPromptSubmit`) already won and the Stop is dropped. Otherwise, the transition to `idle` is applied. This protects against a late Stop for turn N overwriting the processing state of turn N+1.

2. **Screen-scrape fallback**: Regex pattern matching on the live tail of terminal output (`isIdle`, `BUSY_PATTERNS` in `providers/idle.ts`). Used when hooks aren't installed (third-party providers, broken hook script) or to auto-accept trust/review startup dialogs. Interstitial matching is guarded against historical scrollback: a provider prompt that appears after the matched dialog text means the dialog has already cleared. The busy-pattern check uses a tighter ~12-line window so transient MCP-boot messages (`esc to interrupt`) that scroll into history do not mask a settled idle prompt. Each adapter's `detection` declares `idlePatterns` (prompt regexes); the busy patterns are common to all providers. The Claude prompt regex `/^❯\s/m` accepts both U+0020 and U+00A0 (NBSP) after `❯`.

3. **Staleness fallback**: A `processing` or `blocked` state whose file is older than 15 s, or a `starting` one older than 5 min, is checked again: `processing` in the transcript, then on the screen; `blocked` on the screen.

4. **Orphan GC**: only `list --reconcile` and `status --reconcile` delete state files. A session is dead when `checkSessionAlive()` gives `false` and its recorded PID does not run. `null` (a timeout, a busy tmux server) deletes nothing, and a `crashed` state stays.

-> See: [src/lib/core/agent/session-state.ts](../../../cli/src/lib/core/agent/session-state.ts), [src/lib/core/agent/hook-event.ts](../../../cli/src/lib/core/agent/hook-event.ts), [src/lib/core/agent/lifecycle.ts](../../../cli/src/lib/core/agent/lifecycle.ts), [src/lib/core/agent/tmux.ts](../../../cli/src/lib/core/agent/tmux.ts)

### State Machine

```
States: starting, idle, processing, blocked, crashed
File existence = active session; file deletion = session ended. `crashed` is a
dead-but-retained tombstone (kept until an explicit kill). Every transition
stamps `statusEnteredAt` (status-edge generation key). See [state-contract.md](state-contract.md#crash-contract-fail-closed-crashed-tombstone).

Transitions:
  [yaco agent start]   → starting
  [waitForReady: hook says idle/processing] → adopt hook status (primary path)
  [waitForReady: screen idle, hook silent]  → idle (fallback)
  SessionStart         → idle        (not from processing or blocked(permission|question); there it can only change `sessionId`)
  UserPromptSubmit     → processing  (from starting or idle)
  PreToolUse / PostToolUse → processing  (PreToolUse of a question tool → blocked(question))
  PreCompact / PostCompact → processing / idle for a manual one (no Stop comes after it), no change for an automatic one
  Notification         → idle (idle_prompt), or blocked(permission) (permission_prompt, unless blocked(question))
  PermissionRequest    → blocked(permission), or blocked(question) for a question tool
  [yaco agent send]    → processing  (optimistic hint; hook overwrites)
  Stop / StopFailure   → idle        (after 120ms debounce; dropped if state mutated during the pause)
  SessionEnd           → idle        (context reset safe — process may still be alive)
  [wrapper EXIT trap, exit 0 / matching kill sentinel]  → [file deleted]
  [wrapper EXIT trap, non-zero agent exit]              → crashed (+exitCode; mark-crashed / fallback)
  [tmux session confirmed dead]  → [GC deletes file]  (three-state: only on false, not null; never a crashed tombstone)
  [yaco agent kill]    → [file deleted]  (clears any status, incl. crashed; `CONFLICT` when the agent runs and this tmux server does not have it)
  [bootstrap death]    → [file deleted + Error thrown]  (start never returns phantom state)

Context window reset sequence:
  SessionEnd → idle → SessionStart → idle (new sessionId) → seamless
```

-> See: [lifecycle.md](lifecycle.md) for visual state diagrams and sequence flows.

### Exit-Trap Wrapper

All agent commands run inside `${YACO_HOME:-~/.yaco}/agent-wrapper.sh` (path
from `src/lib/core/paths/yaco-home.ts#agentWrapperPath()`), which sets a bash
`EXIT` trap. On process exit (normal, error, or signal), the trap deletes
the state file directly.

- **Sole shell artifact.** The wrapper body is shipped as a real file at `cli/scripts/agent-wrapper.sh` and installed to `${YACO_HOME}/agent-wrapper.sh`. Shell is the only stack where the EXIT trap reliably fires when the tmux pane dies abruptly, so this stays out of TypeScript by design (Shell Boundary). At runtime, `ensureHooks` refreshes the managed wrapper from the packaged copy — `<package-root>/scripts/agent-wrapper.sh`, resolved by `package-root.ts` and never by a checkout, cwd, or `$YACO_REPO_ROOT`. A missing packaged copy is a broken install and raises `INTERNAL`.
- **Own state found at exit** — the EXIT trap looks at three names: the one that `tmux display-message -t $TMUX_PANE` gives its own pane, the startup handle, and the target of its rename breadcrumb. It uses the first whose state file has its own `createdAt`. After a kill tmux has no pane, and after a rename a new session can have the startup handle.
- **Rename breadcrumb** — `renameState()` writes `.renamed-<oldHandle>` in the sessions dir pointing to the new name. Write-before-delete: new state file is written before old is removed, preventing a race where GC deletes the old file between tmux rename and state rename (leaving no file). Callers pass pre-read state to avoid a re-read race with GC. Chain-safe: A→B→C updates A's breadcrumb to point to C. Cleanup: the EXIT trap removes the breadcrumb that leads to its own session; `deleteState()` removes those to the deleted handle, and the one from it when its target has no state; `status` GC sweeps orphans whose target file is gone.
- **Handle-reuse guard** — the wrapper receives the session's `createdAt` and deletes or tombstones only a state file that has it, also at the second look 0.3 s after a delete. A new session can take the handle at any moment.
- **Exit-code branch (fail-closed crash contract)** — the trap captures `ec=$?` first. exit 0 (or a generation-matching `.killing` sentinel → intentional kill) deletes the state file; a non-zero agent exit instead tombstones it as `crashed`+`exitCode` via `"$YACO_BIN" agent mark-crashed` (absolute path exported at start), with an inline `crash_fallback` shell rewrite when the binary can't run. -> See: [state-contract.md](state-contract.md#crash-contract-fail-closed-crashed-tombstone).
- **Primary cleanup mechanism** — the only code path that deletes (or crash-tombstones) state files on session end.
- **Essential for Codex** (which lacks `SessionEnd` hook) and Claude crash scenarios.
- **Complements the TS hook-event handler** — hooks handle status transitions (`idle`/`processing`/`blocked`); wrapper owns end-of-life file lifecycle (delete vs. crash tombstone).
- **Login + interactive bash for the agent** — after the trap is installed, the wrapper runs the agent via `bash -lic 'exec "$@"' _ "$@"` so claude/codex inherit the same env as if launched from a hand-opened terminal: sources `/etc/profile`, `~/.profile`, `~/.bashrc`; picks up `SSH_AUTH_SOCK` (via keychain), full PATH (cargo/nvm/cuda/etc.), and other interactive-shell exports. Without this the workflow → agent → tmux → `/bin/sh -c` chain skipped every shell init and the agent had a stripped-down env. The wrapper also `unset`s `npm_(config|lifecycle|package)_*` first because tmux server caches its initial env — vars leaked when the parent was launched via `npm run` (e.g. `npm_config_prefix`) make nvm refuse to initialize.

-> See: [src/lib/core/agent/lifecycle.ts](../../../cli/src/lib/core/agent/lifecycle.ts), [scripts/agent-wrapper.sh](../../../cli/scripts/agent-wrapper.sh), [src/commands/agent/start.ts](../../../cli/src/commands/agent/start.ts)

### Hook Installation

`yaco agent hooks install` (handler in `src/commands/agent/hooks/install.ts`)
calls `ensureHooks` for both providers. `ensureHooks` ensures
`${YACO_HOME}/agent-wrapper.sh` exists and is executable, refreshing it from
`cli/scripts/agent-wrapper.sh` when source is available, then merges
yaco-owned entries into the provider configs. This keeps `agent start`
working from non-YACO project directories after `tools/install.sh` has written
the managed wrapper.

The canonical entry point for hook merging is now `yaco install` (writes the
same configs plus the rest of the install state). `yaco agent hooks install`
remains as the focused command for re-installing hooks only.

- **Idempotent overwrite.** For each hook event the installer computes the target group, finds any pre-existing yaco-owned entry (identified by the `yaco-agent-hook` marker OR a hook command containing `agent hook-event <Event>`), and replaces it in place when the content differs. Unrelated user entries are preserved verbatim, in their original position.
- **Matcher discipline.** Tool-scoped events (`PreToolUse`, `PostToolUse`, `Notification`, `PreCompact`, `PostCompact`, `PermissionRequest`, `PostToolUseFailure`) read `matcher` as a tool-name filter and get `"*"`. Every other event gets **no** `matcher` at all — for `SessionStart` it filters the start *source* (`startup|resume|clear|compact`), so a label there compiles to a regex matching nothing and silently disables the hook, and an absent matcher means "match all". Ownership is therefore decided by the command (`isYacoOwnedGroup`), with the legacy `matcher === "yaco-agent-hook"` case retained only to recognize and overwrite groups written by installs that made exactly that mistake.
- **Hook command — canonical form.** `<absolute-yaco> agent hook-event <Event>`, resolved by `package-root.ts#yacoExecutable()`: `$YACO_PATH` → an explicitly supplied `$YACO_BIN_DIR/yaco` → an executable `yaco` on `$PATH` that is not a `node_modules/.bin` shim → `<package-root>/bin/yaco.mjs`. The last rung always exists, which is why there is no literal `"yaco"` below it — that one wrote a command failing silently at every fire. The PATH rung is what stops a command run from a checkout repointing global hooks at that checkout; skipping npm's workspace shims is what stops the PATH rung from doing the same thing. Absolute paths ensure the hook works when the tmux server / provider runs with a stripped PATH; `node` itself must still be on it, which is the npm global-bin contract. A runtime plus a source path is never emitted: the checkout is not guaranteed to be reachable at hook-fire time.
- **`MessageDisplay` is the exception.** It runs about ten times a second in each Claude session, so its command is plain shell and starts no yaco. It is a constant: it finds the home of its session when it runs, so an install from an isolated home does not change it.
- **A hook runs a bundle of its own.** `bin/yaco.mjs` gives `agent hook-event` to `dist/hook.cjs` (entry `commands/agent/hook-event.ts#runHook`), and every other command to `dist/yaco.mjs`. `runHook` reads stdin, writes the state, ignores each failure and exits 0. The bundle is CommonJS, so a module that `lib/core/agent/hook-event.ts` takes with `import()` (`whoami.ts`, `tmux.ts`, `origin.ts`, `providers/output.ts`) and the built-in modules below it load only when an event needs them. A tool event of a known session loads none of them, and no `node:crypto`, `node:child_process` or streams (`test/unit/hook-process.test.ts`).
- **One ownership vocabulary.** `isYacoHookCommand` (and `providers/hooks.ts#hookState`) match a command containing `agent hook-event`, and `isYacoHookCommand` also the one of the live text; the `yaco-agent-hook` marker is still recognized so marker-owned groups from older installs are migrated in place.

### Session ID Resolution

`sessionId` identifies the agent's own conversation — usable with `claude --resume <uuid>` / `codex resume <uuid>`. Resolved from local files, not hooks alone:

| Provider | Source | Method |
|----------|--------|--------|
| Claude | `~/.claude/sessions/<pid>.json` | Direct PID filename match, then fallback scan |
| Codex | the log that the process has open for writing, `~/.codex/sessions/**/rollout-*-<id>.jsonl` | `/proc/<pid>/fd`, or `lsof` on a Mac (`processes.ts#writtenFiles`) |

**Claude resolution:** PID-based. The state file `pid` field stores the agent CLI PID (not the tmux pane PID). `getAgentPid()` in `tmux.ts` searches the live descendant tree under `#{pane_pid}` and prefers the expected provider command (`claude` / `codex`) instead of assuming a fixed 1-2 level shape. `status` corrects a stale PID in its answer; only `--reconcile` writes it.

**Codex resolution:** an id counts only with a proof: a hook gives it with the first prompt, and before that the process has its log open for writing (`session-id.ts#codexThreadId`). While Codex starts it also reads the newest logs of the folder. Folder, time and name prove nothing: several sessions can start in one moment, and then one showed the conversation of another, and a restart resumed it. The process counts only below the wrapper of this start, whose arguments have the `createdAt` of the state. With no such process or log, or with two logs, the session stays `"pending:awaiting-first-prompt"`.

**Timing:** Claude session files exist at CLI boot. An empty Codex start is `"pending:awaiting-first-prompt"` until `status` finds its log (only `--reconcile` writes it), or until the first prompt. Resume sessions skip polling entirely — the sessionId is known upfront from `--resume <id>` or `resume <id>`, also behind the name, and for Codex behind each other flag.

**Race avoidance:** `session-state.ts` writes state atomically via temp-file + rename. `start()` syncs the latest state file after readiness instead of trusting hook order, and `status` corrects PID/sessionId drift in its answer; only `--reconcile` writes it. The wrapper EXIT trap compares `createdAt` before deleting so older exits cannot wipe a newer recycled handle.

### Read Ordering

Every read path that enumerates a directory or resolves a tie returns a **total,
name-derived order**. A raw directory read has none.

| Rule | Where |
|------|-------|
| Session handles are enumerated ascending — the order behind `agent list`, `agent summaries`, and every `listByPath` caller | `session-state.ts#listStateHandles` |
| Codex rollout day directories and `~/.claude/sessions` are read sorted, so "the first file naming this session" is a defined choice | `providers/output.ts`, `session-id.ts` |
| History rows sort by recency, then ascending `sessionId`; an unparseable `updatedAt` ranks after every real timestamp | `providers/history.ts#finalizeHistory` |
| A session id reachable twice — the Claude scan spans every directory of the project's subtree, and a thread resumed under a second cwd is logged under both — resolves to its newest tail, ties broken by the ascending log path, so no directory-read order reaches the output | `providers/history.ts#newestPerSession` |
| Each `threads` query that selects by time orders by its timestamp **and** `id` — `created_at` is second-precision, so concurrent threads tie routinely and SQLite leaves tied rows to the query plan | `providers/codex-thread-window.ts` |
| The packaged skill names are listed once, ascending, for both readers of the manifest — `install` plants a link per name, `doctor` reports the names that have none and shows only the first three | `package-root.ts#listSkillNames` |
| Every `project move` plan array is ordered: session and `~/.claude/projects` rows by name, a claude item's `.jsonl` list by name (which also decides *which* file the item's `cwd` is read from), rollout rows by ascending path, and `threads` buckets by `oldCwd` with ascending `ids` | `core/project/move.ts`, `providers/project-move.ts` |

Comparison is by code unit — plain `.sort()`, never `localeCompare` — so the order
is a property of the names alone, not of the runtime or the machine's locale.
Three consequences worth stating: the `--limit` window boundary in
`agent history` admits the same row on every call, `agent list` rows are a
stable diffable sequence rather than a set that happens to have an order, and a
`project move` plan — the thing `--json` serializes and the dry-run report
prints — is the same document on every run against the same state.

**A tree is sorted at the end, not at each read.** No traversal order is path
order: a directory and a file can share a prefix (`rollout-a/` beside
`rollout-a.jsonl`), and the directory sorts first as an *entry name* while its
children sort after the file as *paths*. `providers/project-move.ts#rolloutFiles`
therefore collects the walk and sorts once, which also leaves the walk iterative
and indifferent to how deep the tree turns out to be.

Enforced end to end by the golden matrix -> See:
[doc/dev/cli/workflow.md#golden-matrix](../../dev/cli/workflow.md#golden-matrix).
The per-reader tests cannot rest on how a fixture was staged: a directory read
reflects creation order only on filesystems that keep it, and a tmpfs answers in
name order however the directory was built. `test/unit/core/project/move.test.ts`
and `test/unit/package-root.test.ts` therefore mock `readdirSync` to hand their
readers **descending** entries, so the assertion is about the reader rather than
about the machine.

-> See: [src/lib/core/agent/session-id.ts](../../../cli/src/lib/core/agent/session-id.ts)

### Current-Agent Identity (`whoami`)

`yaco agent whoami` resolves the current process back to its YACO-managed
session handle. Text mode prints only the handle; `--json` returns the full
runtime state plus `source` (`tmux-pane`, `session-id`, or `ancestor-pid`).

Resolution is intentionally ordered from strongest to weakest signal:

1. **tmux pane identity** — if `TMUX_PANE` is present, ask tmux for that
   pane's `#{session_name}` and accept it only when a matching YACO state file
   exists. This is the normal local path for both Claude and Codex because the
   YACO handle is the tmux session name.
2. **provider session-id env** — match known tool-subprocess variables against
   state `sessionId`: `CODEX_THREAD_ID` for Codex and
   `CLAUDE_CODE_SESSION_ID` for Claude Code Bash/PowerShell tools and hooks.
   YACO does not use remote-only Claude session variables for local identity.
3. **ancestor PID** — walk the OS parent chain from the current `whoami`
   process and choose the nearest ancestor whose PID matches a YACO state
   `pid`. This handles wrapper/tool nesting without assuming a fixed number of
   process levels; when multiple managed agents appear in the ancestry, the
   closest one wins.

A tool process of the shared Codex daemon uses only step 2: the daemon's pane
and ancestors name the session that started it. YACO starts Codex with
`--no-daemon`, so this concerns sessions that already run on a daemon.

If no signal maps to a live managed state file, the command returns
`NOT_FOUND` instead of guessing.

-> See: [src/lib/core/agent/whoami.ts](../../../cli/src/lib/core/agent/whoami.ts), [src/commands/agent/whoami.ts](../../../cli/src/commands/agent/whoami.ts)

### JSON Output (`--json`) and Dual-Mode Capture

`yaco agent start --json` and `yaco agent status <handle> --json` output full
`SessionState` as JSON inside the envelope. Fields: `handle`, `provider`,
`sessionPath`, `pid`, `sessionId`, `status`, `createdAt`, and optional lineage
`spawnedBy` / `parentSession` (see [state-contract.md](state-contract.md#session-lineage-spawnedby--parentsession)). `yaco agent list --json` returns an array of `AgentSessionRow` — the same fields keyed as `name`, plus the resolved `project`/`projectPath` (see [state-contract.md](state-contract.md#2-runtime-contract--cli-json)).

`yaco agent capture` is dual-mode:
- **text mode** (no `--json`) — the renderer recognizes the handler's `{ text: "..." }` shape and writes the captured pane buffer to stdout verbatim. No JSON wrap, no surrounding text — bytes round-trip.
- **`--json` mode** — same handler return wraps as `{ ok:true, data:{ text:"..." } }` per the dispatcher envelope.

After rendering an envelope, the dispatcher sets `process.exitCode` and returns
instead of calling `process.exit()`. This is load-bearing for large JSON
responses such as `yaco agent history --json`: stdout/stderr must drain fully
before the process exits, otherwise pipe readers can receive truncated JSON.

`yaco agent output-follow` is a third mode: a persistent NDJSON **stdout stream**
(not the single envelope), for provider reply streaming. -> See:
[providers.md](providers.md#provider-output--reply-streaming).

-> See: [src/commands/agent/start.ts](../../../cli/src/commands/agent/start.ts), [src/commands/agent/status.ts](../../../cli/src/commands/agent/status.ts), [src/commands/agent/capture.ts](../../../cli/src/commands/agent/capture.ts), [src/main.ts](../../../cli/src/main.ts) (`render` accepts `{help}` and `{text}` shapes).

### CLI ↔ App Boundary

The CLI owns all provider-native storage; `app/server` consumes structured CLI
surfaces instead of resolving or parsing `~/.claude`, `~/.codex`, or a future
provider home. This keeps each provider's private file/DB/log layout under
`cli/` so adding a provider is one CLI adapter, not edits across the server.

The CLI surfaces `app/server` still **spawns** (all `--json` except the NDJSON
stream):

| Surface | Shape | Server consumer |
|---|---|---|
| `yaco agent usage [provider] [--fresh] --json` | per-provider `{provider, plan?, windows[], checkedAt, error?, saveError?}`; each window is `{window, scope?, percent, resetsAt?}` where `window` is the provider's own identity (Codex a duration — `"5h"`, `"7d"` — Claude a group — `"session"`, `"weekly"`) and `scope` names a model-scoped limit. A failed provider comes back as an entry with `error`. After a rate limit, a network error or a timeout (`RATE_LIMIT`, `IO`, `TIMEOUT`) that entry has the last numbers, with their own `checkedAt`, when they are less than 24 h old and, for a live login, its credential file did not change; a window that has reset since then is left out. Else it has no windows. The exit is non-zero only when no provider reported a window. Cached 120s per provider, bound to the credential file's mtime. After a rate limit, no read but `--fresh` asks the provider again before its `Retry-After` (5 min without one, 1 h at most). Each read, cached or not, also saves a changed live login to its account profile; `saveError` tells why that failed; a lock that another operation has at that moment is not reported, because the next read saves the login | app `/api/usage` proxy + desktop quota rail |
| `yaco agent usage <provider> --account <name> --json` | the same entry plus `account`. A saved, inactive login is copied into a temporary provider home (mode 700), the provider CLI refreshes it there, and the rotated credential is written back to the profile. Codex can refresh the live login during a read, so that read holds the lock of its profile, and `account use` waits for it (`LOCK` after 20 s, `CONFLICT` when the login was refreshed: retry). A signal ends that read only after the answer or the limits (20 s, and up to 50 s for the stop of Codex). The live login is never copied: its numbers come from the cache or the probe of `agent usage` without `--account`. Each profile has one O_EXCL lock. A read, `save` and `use` wait 20 s at most in total for a live owner (`YACO_ACCOUNT_LOCK_TIMEOUT_MS=<ms>` replaces this), then fail with `LOCK`; the lock of a dead process fails at once, and only that error tells the user to remove the lock file. A signal to `yaco`, or a stop of the service that it runs in, does not reach the refresh: the new token is stored, then `yaco` ends without the numbers. This takes 90 s at most for Claude and about 50 s for Codex, when the provider does not answer. Cached 120s per (provider, account), bound to the profile file's mtime | app `/api/usage?provider=&account=` + usage popover Accounts section |
| `yaco agent account list\|save\|use ... --json` | `list`: per provider `{provider, live?: {email?, profile?} or null, accounts[{name, active, expired?}], error?}` (`live` is null when logged out; `expired` marks an inactive Claude login whose tokens are all past their time: `use` and `agent usage --account` refuse it with `ENV` until the user signs in again and saves); `save`/`use` mutate the profile store and the live credential files (atomic write, mode 600) | app `/api/accounts` routes |
| `yaco agent output-cursor <h> --json` | opaque `{token,offset,sourceMtimeMs}` | pre-send reply cursor |
| `yaco agent output-follow <h> --cursor <t> --offset <b> --json` | persistent NDJSON `event`/`end` stream | channel reply streaming (one subprocess per turn) |

Five reads crossed the boundary without crossing a process boundary — the app
calls the same function the command does, through an audited export, and the
argv surface stays exactly as it was so the subprocess remains each route's
rollback path:

| Export | Shape | Replaces | Server consumer |
|---|---|---|---|
| `yaco-cli/core/task#readTaskList` | `Result<{tasks, tasksPath, tasksFile, hint?}>` | `yaco task list --workset all --json` | `GET /api/tasks/:project` |
| `yaco-cli/core/agent/summaries#readSessionSummaries` | per-session `{handle,sessionId,provider,label}` | `yaco agent summaries --path <p> --json` | session-list labels (app-side cache; misses only) |
| `yaco-cli/core/agent#providerCatalog` | provider catalog `{id,label,executable}` | `yaco agent providers --json` | provider-start validation |
| `yaco-cli/core/agent/messages#readMessageRows` | indexed message rows, `role`/`type`/`range` filtered | a metadata sweep plus one child per kept row | channel `/last` |
| `yaco-cli/core/agent#readProjectHistory` | windowed `Result<HistoryWindow>` `{rows, returned, truncated, oldestUpdatedAt}` (always an object, not a bare array); rows tagged live by YACO `sessionId` — an explicit input — and enriched with `spawnedBy`/`parentSession` origin + `tokens`. Every provider scan is capped at `limit + 1`, which is exact under `--since` because the cutoff and the merge key on the same `updatedAt` | `yaco agent history --path <p> --json`, whose strict parser (unknown flag / bad value / stray positional → `USAGE`) and ISO-8601-only `--since` are unchanged and still shipped | History tab |

Other in-process reads have no command: `readChatPage`
(`GET /api/sessions/:handle/chat`), the prompt view, running tools, live text, the
composer, the input box and schedules.
-> See: [providers.md](providers.md#chat-transcript)

-> See: [read-path.md](read-path.md) for the rule that admits a read, what each
move measured, and how to put one back.

The app still reads **YACO-owned** state files directly (`${YACO_HOME}/sessions`,
`projects.json`) for fast session lists and file-watch signals — those are
YACO-owned snapshots, not provider storage. `AgentSession.provider` is a bare
`string` trusted from the YACO state file, validated against the catalog only on
start (`shell` bypasses the catalog).

**Capture vs. output-follow.** `capture` snapshots the rendered tmux pane
(provider-agnostic, point-in-time, lossy) for raw terminal fallback and idle
screen-scraping. `output-follow` reads provider-persisted logs and emits
turn-scoped reply events (`interim`/`question`/`final`); it is the primary
channel reply path when a provider declares `output`, with `capture` the
fallback when it does not. The CLI owns log location, byte reads, buffering,
offset advancement, and line classification; the app owns stream **timeout** and
the AskUserQuestion Escape side effect — the CLI never emits a `timeout` event.

**Browser presentation lives in app/ui, not the CLI.** `app/ui` owns a
provider-keyed presentation config (`app/ui/src/lib/providerUi.ts`,
`ProviderUiConfig`): icon, xterm contrast floor and OSC report suppression. The
controls that start a session offer each provider in it. It is a UI-local **superset** of the CLI
catalog — it also carries `shell` and a generic terminal fallback, neither a CLI
agent provider.

**OSC runtime vs. browser presentation split.** Terminal behavior is owned by
runtime: if it must happen with **no browser attached**, it is CLI provider-
runtime config (`TuiProvider.terminal` — launch env, detached-tmux OSC 10/11
color *responder*); if it only matters while **xterm renders to a human**, it is
app/ui config (`ProviderUiConfig.terminal` — xterm OSC *suppression*, contrast
floor). The same provider can require opposite actions in the two domains, so a
single shared OSC flag would be wrong.

-> See: [providers.md](providers.md#provider-adapter-model), [src/commands/agent/index.ts](../../../cli/src/commands/agent/index.ts), [src/lib/core/agent/providers/output.ts](../../../cli/src/lib/core/agent/providers/output.ts)

### Provider Isolation

- `env -u CLAUDECODE` prevents nested Claude conflicts
- `env COLORTERM=truecolor` nudges Codex toward truecolor rendering inside tmux
- Codex's provider adapter declares `asksForColors`, so `start` attaches a `tmux pipe-pane` responder right after `tmux new-session` (gated by that flag, no fixed launch delay). The responder watches the real OSC 10/11 query bytes and sends the matching replies back with `tmux send-keys -H`; this preserves the composer background in detached sessions without blind timed injection or visible `^[]10;rgb...` echo. With no launch delay it attaches best-effort and may miss a query Codex emits before pipe-pane is live.
- `--dangerously-skip-permissions` (Claude) / `--yolo` (Codex) for autonomous operation
- Codex "Hooks need review" trust prompt — when the installed hook command's hash changes (e.g. after upgrading yaco's binary path), Codex re-prompts on session start. `start.ts#waitForReady` recognizes both screens (`Hooks need review` numbered menu, `Press t to trust all` overlay) and accepts trust automatically so unattended starts proceed. The auto-answer only fires once per startup interstitial and is skipped if the captured pane shows a later Codex prompt after the matched dialog text.

### tmux Exact-Match Safety

All tmux `-t` targets use the `=` prefix for exact name lookup, preventing cross-session operations (without `=`, tmux treats `-t "foo"` as a prefix match that can resolve to `foo-2` or `foo-bar`). `paneTarget(handle, pane?)` in `src/lib/core/agent/tmux-escape.ts` makes the target, for the CLI and the app server:

- `=<handle>:` is the active pane. The colon is necessary: a command that takes a pane does not find a bare `=name`. Commands that take a session accept it too.
- `=<handle>:.%12` is one pane, for an agent in a [tmux session of the user](state-contract.md#sessions-of-the-user-pane). tmux refuses a pane that is not in that session, so an old id cannot hit another one.

`agentTarget(handle)` (`tmux.ts`; `session-state.ts` in the app server) reads the pane from the state file.

The shell wrapper (`agent-wrapper.sh`) targets its own pane through `$TMUX_PANE`. Enforced for `tmux.ts` by source-scan tests in `test/tmux.test.ts`.

-> See: [src/lib/core/agent/tmux.ts](../../../cli/src/lib/core/agent/tmux.ts)

### What Ends the tmux Server

All sessions of a machine are in one tmux server, so its end is the end of each agent. Three measures of yaco:

- **`kill-server` is refused in the server**, for each client and also at the prompt inside tmux, while a session of `yaco agent` is on it, in any pane. `GUARD_SERVER` sets the aliases for the command and its three abbreviations with each new agent session. They have the numbers 71300 to 71304 in `command-alias`; tmux takes the lowest number, so an alias of the user for one of these names wins. The answer has exit code 1 and names the planned stop: `tmux kill-server-and-agents`. It holds only for the default socket (`/tmp/tmux-<uid>/default`): a server on another socket (`-S`, `TMUX_TMPDIR`), or without an agent, ends as before. tmux 3.2 does not know the check and ends as before too.
- **No session of yaco starts the server** (`START_SERVER`). The command line of the server is that of the client that starts it, for all its life. With the first session in it, a `pkill -f` with a word of the first prompt, its handle or its folder ended every session. `exit-empty` is off until a session is there, and `SERVER_HAS_SESSION` puts the value of the user back, with the next session that yaco starts. When the first session is refused, the empty server waits for the next one: a start at the same moment can count on it. A server that runs already keeps its command line, and so does one that the user started.
- **`focus-events` only from tmux 3.8.** An older server crashes when a client that gets the focus has just lost its session.

Not closed: a signal to the server itself (`pkill tmux`, `kill <pid>`), and `systemctl --user stop` of its scope.

### cgroup Escape (Linux + systemd hosts)

When the runtime is invoked from a process inside a nested systemd `.service` cgroup (e.g. spawned by a `workflow-server.service`), naïvely calling `tmux new-session` puts the spawned tmux server in the same cgroup. `systemctl restart` of the parent service then SIGTERMs the entire cgroup — including every agent session.

`cgroupEscapeNeeded()` in `src/lib/core/agent/tmux.ts` detects this case (Linux + `systemd-run` available + leaf cgroup ends in `.service` and isn't `user@<uid>.service`), and `tmux-escape.ts` prefixes the [start of the server](#what-ends-the-tmux-server) with `systemd-run --user --scope --unit=yaco-tmux-server-<unique name>`. The scope has `ManagedOOMPreference=avoid` (systemd-oomd takes it last) and `OOMPolicy=continue` (an OOM kill of one process does not stop the scope). tmux ends up in a transient `.scope` outside the parent's control-group; the parent restart leaves it alone.

**The escape has one destination, because tmux has one server.** Only the invocation that finds no server actually starts one; every later `new-session` is handled by that existing server, which forks the pane into *its* cgroup whatever scope the requesting client ran in. So the escape is applied to the server-starting invocation alone (`isTmuxServerRunning()` gates it) and gives the scope a name of its own. `--description` is set because systemd otherwise takes the command line.

The name is new for each founding: a daemon that a session forked (`ssh-agent`) can keep the old scope loaded, and a fixed name would then refuse the next founding. Concurrent founders each get a scope. tmux elects one server, and the other scopes end with their clients. There is no retry: when the session cannot be created, `start` fails with the reason of tmux.

The refresh of a saved login (`agent usage --account`) has the same problem: a stop of the service would end the provider CLI between the rotation of the token and its write. `providers/refresh-command.ts` starts it in an anonymous `systemd-run --user --scope` when the same check says so and the user manager can start a scope.

Detection result is cached per process. macOS and non-systemd Linux return `""`: no wrapping. launchd doesn't have cgroup-style group-kill semantics, so macOS doesn't need this.

> The scope ends when the **server** exits, not when a session does.
