# Lifecycle

> Last updated: 2026-08-12 (Bootstrap failure has two channels: an absent executable is refused before anything is created; everything else the provider rejects is carried out of the dying pane as `.exit-<handle>`. Prior — crash contract: a non-zero agent exit tombstones the session as `crashed`+`exitCode` via `mark-crashed` or an inline fail-closed fallback; a generation-scoped `.killing` sentinel distinguishes an intentional kill; GC + `start` reclaim skip a `crashed` tombstone. `setStatus` stamps `statusEnteredAt` on every transition.)

Visual state diagrams and sequence flows for session lifecycle. For the text-based state machine summary, see [architecture.md](architecture.md#state-machine). For provider-specific hooks and assumptions, see [providers.md](providers.md).

## State Diagram A: State File Status

Core state machine governing `${YACO_HOME:-~/.yaco}/sessions/<handle>.json`.

```mermaid
stateDiagram-v2
    [*] --> NO_FILE : initial (session does not exist)

    state "State File Exists" as EXISTS {
        starting --> idle : bootstrap success (idle prompt / SessionStart)
        starting --> processing : bootstrap success (UserPromptSubmit)

        idle --> processing : UserPromptSubmit hook
        processing --> idle : Stop / StopFailure hook (after 120ms debounce)

        idle --> blocked : PermissionRequest / Notification / question tool
        processing --> blocked : PermissionRequest / Notification / question tool
        blocked --> processing : answer / PostToolUse (last-event-wins)

        processing --> crashed : non-zero agent exit (mark-crashed / fallback)
        blocked --> crashed : non-zero agent exit
    }

    NO_FILE --> starting : yaco agent start (writeState)

    starting --> blocked : unknown startup screen for 60 s
    starting --> NO_FILE : yaco agent kill
    starting --> NO_FILE : wrapper EXIT trap (createdAt match)
    starting --> NO_FILE : passive GC (reconcile/status)

    idle --> NO_FILE : yaco agent kill
    idle --> NO_FILE : wrapper EXIT trap (createdAt match)
    idle --> NO_FILE : passive GC (reconcile/status)

    processing --> NO_FILE : yaco agent kill
    processing --> NO_FILE : wrapper EXIT trap (createdAt match)
    processing --> NO_FILE : passive GC (reconcile/status)

    crashed --> NO_FILE : yaco agent kill (ONLY — GC + start reclaim skip crashed)

    note right of EXISTS
        Runtime reconciliation on read (no file mutation):
        • liveness=false → not found + delete state file
        • status === crashed → dead-but-retained (never GC'd,
          never reclaimed by start; only kill clears it)
        • processing + mtime > 30min → capturePane detection
        • starting + mtime > 30min → same as above
        • pid/sessionId backfilled from live process/provider metadata
        • SessionEnd hook → idle (no file delete,
          process may still be alive after context reset)
        • Stop debounce drops stale Stop if a fresher event
          mutated state during the 120ms re-check window
        • GC only triggered passively in
          reconcile/status / kill / EXIT trap, not background
    end note
```

## State Diagram B: Tmux Session Lifecycle

```mermaid
stateDiagram-v2
    [*] --> created : tmux new-session

    created --> alive : agent process started
    alive --> alive : sendKeys / capturePane / rename

    alive --> dying : agent process exit
    alive --> dying : yaco agent kill (kill-session + deleteState)
    alive --> dying : user manual kill

    dying --> EXIT_TRAP : wrapper EXIT trap fires
    EXIT_TRAP --> cleaned : state file deleted (exit 0 / matching kill sentinel)
    EXIT_TRAP --> tombstoned : non-zero agent exit → crashed (mark-crashed / fallback)
    EXIT_TRAP --> preserved : state file preserved (createdAt mismatch, handle reused)
    cleaned --> [*]
    tombstoned --> [*]
    preserved --> [*]

    alive --> orphan : tmux server crash / reboot
    orphan --> cleaned : passive GC (reconcile/status)
    cleaned --> [*]

    note right of dying
        wrapper on EXIT (ec=$?):
        1. find the state file with its own createdAt
           (pane name / startup handle / breadcrumb)
        2. none → nothing to do
        3. exit 0 OR matching kill sentinel → delete on match
        4. non-zero, no matching sentinel → mark-crashed
           (inline crash_fallback if YACO_BIN can't run)
        explicit kill path usually has yaco agent delete file first,
        wrapper is no-op
    end note
```

## State Diagram C: Name Sync

Strong guarantee: tmux session name = state file handle. Agent internal name is best-effort (Claude: verifiable via session file; Codex: pane capture only).

```mermaid
stateDiagram-v2
    [*] --> STRONG_SYNC : tmux new-session + writeState

    state "tmux/state strongly consistent" as STRONG_SYNC
    state "agent name syncing" as AGENT_SYNCING
    state "three-layer consistent (if provider can confirm)" as FULL_SYNC

    STRONG_SYNC --> FULL_SYNC : Claude --name (explicit or injected for default)
    STRONG_SYNC --> AGENT_SYNCING : Codex /rename (all starts)
    AGENT_SYNCING --> FULL_SYNC : provider confirmed rename
    AGENT_SYNCING --> STRONG_SYNC : best-effort done but unverified

    FULL_SYNC --> AGENT_SYNCING : rename / resume + --name
    STRONG_SYNC --> AGENT_SYNCING : rename / resume + --name

    note right of STRONG_SYNC
        Strong guarantee:
        • tmux session name = state file handle

        Best-effort:
        • agent internal name converges via --name or /rename
        • without provider-specific verification,
          agent layer is not a strong consistency contract
    end note
```

## Bootstrap Failure: What Start Can Name, and What Only the Provider Can

`start` binds four yaco flags, gives its help for `--help` before `--`, and forwards every other token to the provider CLI
verbatim. That is deliberate — it is what lets a caller pass arbitrary provider
arguments through — and it has one unavoidable consequence: **a mistyped yaco
flag is a provider error.** yaco cannot validate it away without taking
passthrough with it. So bootstrap failure is reported on two different channels,
and which one applies is fixed by whether yaco could have known in advance.

| | Absent executable | Everything else the provider rejects |
| --- | --- | --- |
| Known before launch | yes — `which(<executable>)` | no |
| Reported by | `CliError(ENV)`, exit 3, naming the executable | `died during bootstrap (<exe> exited <n>)` + the provider's own text, exit 5 |
| When | before the handle is resolved: no state file, no tmux session, nothing to orphan | after the fact, from the pane |

The precheck is the same `which` behind `doctor`'s `providers` check and the
provider lines of `agent status` ([which.ts](../../../cli/src/lib/core/which.ts)),
so a machine where `doctor` reports `claude: not found` is exactly the machine
where `yaco claude` refuses.

The second channel needs the pane, and the pane is destroyed with the session.
The wrapper's EXIT trap runs while the pane still exists — the wrapper *is* its
process — so that is where the capture happens; see
[Sequence Diagram 5](#sequence-diagram-5-wrapper-exit--handle-reuse-guard).

## Sequence Diagram 1: Claude Start Flow

Claude x with/without prompt x with/without `--name`.

```mermaid
sequenceDiagram
    participant U as Caller
    participant M as yaco agent start
    participant T as tmux
    participant A as Claude
    participant H as yaco agent hook-event
    participant S as state file

    U->>M: start("claude", args)
    M->>M: resolvedName (user-provided or word-based default)
    opt no --name in args
        M->>M: inject --name resolvedName into commandArgs
    end
    M->>S: write {status: starting, pid: 0, sessionId: ""}
    M->>T: tmux new-session (wrapper + claude --name <handle> ...)
    M->>M: poll getAgentPid (BFS, preferredCommand=claude)
    M->>M: pid found

    Note over A: Claude starting (--name applied natively)...

    alt no prompt
        Note over A: shows idle prompt (❯)
        A->>H: SessionStart
        H->>S: status→idle
        Note over M: waitForReady: state=idle → ready=true (hook-first)
        Note over M: screen scrape only used as fallback / trust dialog
    else with prompt
        Note over A: receives prompt, starts processing
        A->>H: UserPromptSubmit
        H->>S: status→processing
        Note over M: waitForReady: state=processing → ready=true (hook-first)
        Note over M: contract: return on processing, don't wait for task completion
    end

    M->>M: waitForSessionId (3s poll)
    Note over M: ~/.claude/sessions/<pid>.json
    M->>S: syncStateAfterStart(pid, observedStatus, sessionId)
    Note over M: syncStateAfterStart only allows forward transitions:<br/>starting→idle or starting→processing<br/>never downgrades processing→idle
    M-->>U: return SessionState (or throw if session died)

    Note over S: guarantee: status ∈ {idle, processing}<br/>pid > 0, sessionId best-effort resolved<br/>if session dies during bootstrap → throw, never return phantom state
```

## Sequence Diagram 2: Codex Start Flow

All Codex starts (with or without `--name`) sync the provider title with `/rename`. P6 confirmed: Codex accepts `/rename` during processing, so YACO gates only on whether the input prompt is empty.

```mermaid
sequenceDiagram
    participant M as yaco agent start
    participant T as tmux
    participant X as Codex
    participant S as state file

    M->>M: resolvedName (user-provided or word-based default)
    M->>M: stripNameFlag(args) → cleanArgs
    Note over M: only strip --name, everything else passthrough

    M->>S: write {status: starting}
    M->>T: tmux new-session
    M->>T: startOscColorQueryResponder (when adapter terminal.respondToColorQuery)
    M->>M: poll getAgentPid
    M->>S: write pid

    alt with prompt (passthrough)
        Note over X: Codex receives prompt, starts processing
    else no prompt
        Note over X: Codex shows › prompt
    end

    Note over M: waitForReady: idle or processing both accepted<br/>Codex "Hooks need review" → trust-gated (see Startup Trust Gating):<br/>guard pass → auto-dismiss; guard fail → blocked(trust), bail early, no /rename
    M->>T: sendKeysWhenInputEmpty("/rename <handle>")
    Note over M: poll until the composer is empty again (input taken),<br/>with the same startup-dialog handling
    Note over M: title sync is best-effort<br/>start does not wait for the turn to end

    M->>M: sessionId = hook-written value or pending sentinel
    M->>S: syncStateAfterStart
    Note over M: can return during processing phase on bootstrap success; later hooks/status backfill sessionId
```

## Startup Trust Gating (Codex hooks review)

`waitForReady` auto-answers provider `startupInterstitials` by sending their
declared keys. Codex's two **hooks-review** screens (`Hooks need review … Trust
all and continue` and the `t trust all` overlay) are gated behind a
fail-closed predicate `codexHooksAllYacoOwned(sessionPath)` (`lifecycle.ts`),
attached to the interstitial as `guard` + `blockReason: "trust"`
(`providers/codex.ts`). The guard runs **after** the interstitial's
`skipWhenPattern` skip, so only a genuinely-current dialog is gated.

Codex draws `›` before its input prompt and also before the selected row of a
menu (`› 1. Trust and continue`). The last `›` on the screen is the live one:

- The trust-folder pattern matches the dialog through its own selected row. A
  `›` after that row means that the dialog is closed, and yaco sends no key.
- `idlePatterns` rejects a `›` that is, or stands above, a numbered row. A
  numbered draft in the composer (`› 1. …`) looks the same as a menu row, so the
  screen fallback does not read it as idle either.
- The input box rules match each `›`. An open menu thus counts as occupied input,
  and `/rename` waits for it to close.

- **guard passes** → YACO accounts for the entire effective hook set as its own
  → auto-press the keys; the session boots to `idle` as before.
- **guard fails** → `handleStartupInterstitial` writes `setStatus(state,
  "blocked", "trust")`, sends **no keys**, marks the interstitial handled, and
  `waitForReady` **bails early** (returns `false` — its hook-first check only
  returns ready for `idle`/`processing`, so without the bail a `blocked(trust)`
  session would spin to the 30s timeout). `start` returns without `/rename`; the
  `starting`-only guard in `syncStateAfterStart` leaves `blocked(trust)` intact.
  The user attaches, reviews, presses the key themselves, and Codex's
  `SessionStart` hook clears `blocked(trust)` → `idle` (the widened SessionStart
  guard — see [state-contract.md](state-contract.md)).

Claude's **trust-FOLDER** dialog opens on `No, exit`, and an Enter there ends the
provider. Thus yaco sends one key for each look at the screen: `Down` while
`No, exit` is the selected row, `Enter` only when `Yes, I trust this folder` (or
`repository`) is.
Claude draws this dialog two times and drops the keys that came before the second
one. Both keys therefore have a `retryMs`, and yaco sends them again while the
dialog stays open. In some folders the text is "Yes, I trust this repository and my
home folder"; yaco accepts that too. An interstitial without `retryMs` gets its keys only once.

Codex's **trust-FOLDER** interstitial (`Trust this folder?` with
`› 1. Trust and continue` selected) is a
separate per-path mechanism with no foreign-content notion and stays
**unguarded** (pure auto-Enter).

### Unknown startup screens

A start can stop at a screen that yaco does not know: a sign-in, a theme, an update
notice. yaco presses no key there (`startup-screen.ts`). After 60 s a `starting`
session becomes `blocked` with **no** `blockReason`, and `notice` is the text of the
screen without text fields, addresses and what can be a key, if two looks 300 ms apart show text and none of these:

- an open input box, or an idle prompt
- a busy indicator

An empty screen counts only after 5 minutes. 60 s is above a normal slow start: of
2200 starts of Claude the slowest took 5 s to its session id, and of 2695 starts of
Codex by an agent 99.5% took less than 57 s to the hook of the first prompt.

- The resolver derives this state, and `reconcileSession` writes it. Thus the bell and
  the push show it ("Needs you", with the text) at the next pass of the app server:
  8 s while a session starts, works or is at such a screen.
- `start --wait`, `send --wait` and `wait` look each 2 s. They write the block and end
  with `CONFLICT` and the text. `start --wait` ends with `CONFLICT` also at `blocked(trust)`.
- `send` refuses with the text after its usual 1.5 s look, also before the 60 s.
- Limit: a menu whose selected row has `›` and no number (the resume picker of Codex)
  reads as an idle prompt, so it is not reported.
- The block ends with the first hook, or when two looks show an open input box and no work.

### `codexHooksAllYacoOwned` — fail-closed security predicate

Returns `true` only when it can positively verify the whole effective hook set
is YACO's own; on **any** uncertainty it returns `false` (block). It enumerates
**all four** effective Codex hook sources and ANDs them:

- global + project `hooks.json` (`~/.codex/hooks.json`,
  `<sessionPath>/.codex/hooks.json`, JSON), and inline `[hooks]` tables in global
  + project `config.toml` (parsed with `smol-toml` — a malformed file throws
  → block).

Across every source it requires, in order:

1. **Event-key allowlist** — every map key must be in `CODEX_HOOK_EVENTS` (a hook
   under an event YACO never installs is foreign). config.toml additionally
   allows the reserved `state` key, **validated** as Codex's trusted-hash
   bookkeeping (`[hooks.state]`: a record map with no `command`/`hooks` structure
   anywhere) — never blindly skipped, so a handler smuggled under `state` blocks.
2. **Per-source shape** — hooks.json events are `Event: group[]` (array of
   groups); config.toml inline events are the object form `{ hooks: handler[] }`
   (from `[[hooks.<Event>.hooks]]`). A value in the wrong shape → block.
3. **Strict per-handler ownership** — every enabled handler must be
   `type: "command"` whose command is the **exact canonical** invocation
   `<yaco-binary> agent hook-event <Event>` (whole-string anchored, not a
   substring — unlike the `isYacoOwnedGroup` migration helper, so a mixed group
   with one foreign command blocks).

Returns `false` on any foreign handler, unknown event key, wrong per-source
shape, non-command type, unparseable/unreadable source, or unexpected shape.
`bypass_hook_trust` is out of scope (YACO never sets it); plugin-bundled hooks
are not modeled (YACO never installs them) → the conservative default blocks.

-> Tests: `test/trust-gate.test.ts` (registered in `package.json` `test:unit`).

## Sequence Diagram 3: Resume Flow

Claude/Codex x by sessionId or name.

```mermaid
sequenceDiagram
    participant U as Caller
    participant M as yaco agent start
    participant T as tmux
    participant A as Agent
    participant S as state file

    U->>M: start(provider, ["--resume", id, "--name", handle])
    M->>M: extractResume → resumeId = id (flag or positional)

    alt Claude
        Note over M: canonicalize: claude --resume <id> --name <handle>
        Note over M: Claude natively supports --resume + --name [verified P1]
    else Codex
        Note over M: canonicalize: codex resume <id> (--name stripped)
        Note over M: if name requested, provider title sync queues like fresh Codex starts
    end

    M->>S: write {status: starting, sessionId: resumeId}
    M->>T: tmux new-session
    M->>M: poll getAgentPid
    M->>M: waitForReady

    opt Codex
        M->>T: sendKeysWhenInputEmpty("/rename <handle>")
        Note over M: best-effort async title sync; no settle wait
    end

    Note over M: skip waitForSessionId (sessionId already known)
    M->>S: syncStateAfterStart
    M-->>U: return SessionState (or throw if session died)
```

## Sequence Diagram 5: Wrapper EXIT + Handle Reuse Guard

```mermaid
sequenceDiagram
    participant W as Wrapper (EXIT trap)
    participant S as state file

    Note over W: Agent process exits → EXIT trap fires

    W->>W: names = name of own pane in tmux, $sn (startup handle), target of .renamed-$sn
    W->>S: read createdAt from each state file
    W->>W: rm -f .renamed-$sn, if it leads to this session

    alt one has createdAt == startup createdAt, and exit 0 or matching kill sentinel
        W->>S: rm -f state file
        W->>W: sleep 0.3
        W->>S: rm -f state file, if a late hook wrote it again (createdAt still matches)
    else one has it, and any other exit
        W->>S: exit report + crash tombstone
    else none has it
        Note over W: killed already, or a new session has the handle: nothing to do
    end
```

**Exit report (`.exit-<handle>`).** On the same non-zero-exit branch that writes
the crash tombstone, the trap first captures its own pane —
`tmux capture-pane -t $TMUX_PANE`, up to 40 non-blank lines — and writes it
beside the state file as `.exit-<handle>`: `createdAt` (the same generation
discriminator the tombstone uses), the exit code, then the text. An intentional
kill takes the other branch and writes nothing; there is no error to explain.

This is the only moment the output exists to be read: from outside, a session
tmux still reports as alive has a pane that has not died yet, and one it reports
as gone has no pane at all. Ordering is therefore race-free rather than
best-effort — the trap completes before the wrapper exits, and the pane outlives
the wrapper, so a session `checkSessionAlive` confirms dead is one whose report
is already on disk. `start` reads it (`readExitReport`, which rejects any other
generation) and `deleteState` removes it with the handle's other breadcrumbs.

**Wrapper environment (lineage capture).** Before launching the provider, the
wrapper also exports `YACO_AGENT_HANDLE="$sn"` (so a child `yaco agent start`
records `parentSession`) and `unset`s the one-shot `YACO_AGENT_SPAWNED_BY` web
marker so it cannot leak into long-lived child sessions. A child renamed-parent
handle stays valid because `start()` normalizes it through the `.renamed-*`
breadcrumb chain — which `renameState()` keeps chain-safe by re-pointing
incoming breadcrumbs to the new handle (a→b→c leaves both `.renamed-a` and
`.renamed-b` pointing at `c`). -> See: [state-contract.md](state-contract.md#session-lineage-spawnedby--parentsession)

-> See: [architecture.md](architecture.md#exit-trap-wrapper), [src/lib/core/agent/lifecycle.ts](../../../cli/src/lib/core/agent/lifecycle.ts), [scripts/agent-wrapper.sh](../../../cli/scripts/agent-wrapper.sh)
## Rename Link Integrity

Handles are stored in two places outside the renamed session's own state file:
child sessions' `parentSession` lineage and tasks' `agents` links. `yaco agent
rename` re-points both so a rename never orphans a reference.

The session-state/tmux rename (`renameState` + tmux rename) is
**authoritative** and is allowed while the agent is `processing`. Provider
in-TUI `/rename` is best-effort and input-empty gated: it sends immediately only
when the prompt is empty, otherwise a detached helper waits for the input to
clear. The two reference rewrites run **after** the authoritative rename and are
**best-effort**: a failure is collected as a warning, never aborting the session
rename.

- **Child lineage** — `rewriteChildParentSessions(old, new)` scans live state
  files and rewrites any `parentSession === old` to `new`. Idempotent.
- **Task links** — the task store is resolved from the renamed session's
  `sessionPath` via `resolveTasksPathForSessionPath()`, which walks upward to the
  first ancestor containing `.yaco/plan/tasks` and returns that path (so a
  worktree or subdirectory `sessionPath` still resolves). `rewriteTaskAgentHandle(tasksPath, old, new)` rewrites
  matching `agents` entries under the tasks-file lock — order-preserving, deduped
  if `new` was already linked, patched per-source-file so unrelated tasks aren't
  re-normalized. Idempotent.

If no task store resolves, or either rewrite throws, the rename still succeeds
and the cause is returned in `data.warnings` (`--json`). No durable alias table
is added; `.renamed-*` breadcrumbs remain wrapper-cleanup / stale-env-handle
support only, not the link model.

-> See: [src/commands/agent/rename.ts](../../../cli/src/commands/agent/rename.ts), [src/lib/core/task/link.ts](../../../cli/src/lib/core/task/link.ts), [src/lib/core/task/store.ts](../../../cli/src/lib/core/task/store.ts), [task.md](task.md#agents-link-rewrite-on-rename)
