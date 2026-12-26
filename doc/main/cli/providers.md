# Providers

## Supported Providers

| Provider | CLI Command | Idle Pattern | Flags |
|----------|------------|--------------|-------|
| claude   | `env -u CLAUDECODE claude` | `^❯\s` (NBSP-tolerant) | `--dangerously-skip-permissions` |
| codex    | `env COLORTERM=truecolor codex` | `›` prompt | `-c features.hooks=true --no-daemon --yolo` |

## Provider Adapter Model

YACO providers are **local TUI CLIs running in tmux**. The browser attaches to
the provider's TUI; YACO reconstructs session metadata, history, summaries, and
reply events from provider-persisted files and databases. ACP / JSON-RPC agent
streams are out of scope — there is no agent control protocol, only a local CLI
stdout stream over persisted logs (see [output-follow](#provider-output--reply-streaming)).

Each provider is a typed adapter (`TuiProvider`) under
`src/lib/core/agent/providers/`. The registry (`providers/index.ts`:
`getProvider`, `listProviders`, `listProviderIds`, `hasProvider`) is the single
authority.

A provider's **identity** — `{id, label, executable}` — lives one level up, in
`src/lib/core/agent/provider-catalog.ts`, and the adapters spread it rather than
declaring their own literals. That is what lets `app/server` hold the startable
catalog in process (`yaco-cli/core/agent#providerCatalog`) without loading an
adapter: the registry reaches tmux, hook installation and the session lifecycle,
none of which an exported closure may contain. There is one definition, so the
two cannot disagree; `test/providers.test.ts` asserts it anyway, which is what
catches a third adapter that writes its own literals.
-> See: [exports.md](exports.md)

These capabilities are **not** on `TuiProvider`: history, messages, summaries, chat
transcript, composer and input box. `app/server` uses them in process, so each has a
registry in its own module, where no adapter is reachable. Tests assert that every
provider has its entries.

All provider-specific filesystem, database, and log parsing lives under `cli/`.
`app/server` never resolves or parses `~/.claude`, `~/.codex`, or a future
provider home directly — it consumes `yaco agent ... --json` or one explicit CLI
stream. Adding a TUI provider is **one CLI adapter plus UI metadata**, not edits
across start, status, session-id, history, streaming, project move, doctor, and
terminal quirks.

Adapter responsibilities, by capability:

| Capability | Required? | Owns |
|---|---|---|
| `command` | yes | launch command (`build`), resume canonicalization (`normalizeResumeArgs`), name-flag policy (`normalizeStartArgs`/`postStartInputs`), live rename (`renameInputs`), trust/review prompts (`startupInterstitials` — each may carry a fail-closed `guard`+`blockReason`; see [lifecycle.md](lifecycle.md#startup-trust-gating-codex-hooks-review)) |
| `detection` | yes | `idlePatterns` for the screen-scrape status fallback. The input box has its own rules: [Input Box](#input-box) |
| `sessionId` | yes | session-id env keys, start-resolution strategy, `resolve` from provider storage |
| `hooks` | optional | install/merge, config path, install probe (drives `install` + `doctor`) |
| `terminal` | optional | provider-runtime / headless-PTY terminal compatibility (see below) |
| `output` | optional | output cursor + line classification for reply streaming; absent ⇒ callers fall back to `capture` |
| `projectMove` | optional | provider-native cwd-keyed rewrites (see [Project Move](#project-move)) |

Registered in the read modules rather than on the adapter, for the reason above:

| Reader | Registry | Owns |
|---|---|---|
| history | `providers/history.ts` | History-tab rows. A row's `summary` is the **first meaningful** user message — `<system-reminder>`, command stdout and its caveat dropped, slash commands restored to `/name args`, commands that only set up the session (`/rename`, `/clear`, `/compact`, `/model`, `/effort`, `/login`) skipped, but not an echo of the handle, which only the live labels skip (`providers/prompt-label.ts`, shared with the live-session labels in [Session Summaries](#session-summaries)). Each row also carries `tokens` — the last turn's total token count (a cheap session-size signal read from the log tail: Claude sums `input + cache_creation + cache_read + output` of the last `message.usage` in the JSONL tail it already reads; Codex tail-reads the `rollout_path` for the last `last_token_usage.total_tokens`), `null` when no usage record is reachable. Rows come back newest-first with an ascending-`sessionId` tie break → See: [architecture.md#read-ordering](architecture.md#read-ordering), `src/lib/core/agent/providers/history.ts` |
| `ProviderMessages` | `providers/message-read.ts` | full-inventory message reader: log-path resolution + per-line reconstruction into normalized `{role,types,text,ts}` rows for `agent messages`; unregistered ⇒ `INVALID`. → See [Message Inventory](#message-inventory) |
| summarizer | `providers/summary-read.ts` | the live session's display label; unregistered ⇒ the session is dropped from the list. → See [Session Summaries](#session-summaries) |

The shared runtime owns tmux, YACO state files, wrapper installation, name
validation, send/capture/kill/rename commands, and the HTTP/UI boundary. The
canonical `SessionState` (`handle`, `provider`, `sessionPath`, `pid`,
`sessionId`, `status`, `createdAt`, plus optional lineage `spawnedBy` /
`parentSession`) is the runtime registry; provider-native
state is never canonical — it is only an adapter-owned source for derived data.

### Terminal Runtime Compatibility

`TuiProvider.terminal` is **CLI provider-runtime / headless-PTY** compatibility:
behavior that must work with **no browser attached**.

| Field | Purpose | Example |
|---|---|---|
| `respondToColorQuery` | reply to detached-tmux OSC 10/11 color queries at startup | Codex `true` |

This is **distinct from** the browser presentation policy in app/ui
(`ProviderUiConfig.terminal`: xterm contrast floor + OSC report suppression).
The split rule: **if it must happen with no browser attached, it is CLI runtime
config; if it only matters while xterm renders to a human, it is app/ui config.**
The same provider can require opposite actions in the two domains (a detached
tmux OSC color *responder* vs. xterm OSC *suppression*), so a single shared OSC
flag would be wrong. See [architecture.md](architecture.md#cli--app-boundary).

## Hook Availability

Hook is the **primary** status signal; screen scraping is fallback only (trust dialog auto-accept, hook-less providers). Codex's **hooks-review** trust prompts are not blindly auto-accepted — they are gated by the fail-closed `codexHooksAllYacoOwned` predicate → `blocked(trust)` when the effective hook set is foreign/unverifiable. See [lifecycle.md](lifecycle.md#startup-trust-gating-codex-hooks-review).

| Hook Event | Claude | Codex | Status Effect |
|---|---|---|---|
| SessionStart | Yes | Yes | → idle |
| UserPromptSubmit | Yes | Yes | → processing |
| Stop | Yes | Yes | → idle |
| StopFailure | Yes | No | → idle, with `idleReason: "limit"` for `error: "rate_limit"`, but not when the text says that it is not the usage limit; one of a subagent (`agent_id`) changes nothing |
| PreToolUse | Yes | Yes | → blocked(question) for a question tool, else → processing |
| PostToolUse | Yes | Yes (Bash only) | → processing (error correction + mtime refresh) |
| PostToolUseFailure | Yes | No | → processing |
| PermissionRequest | Yes | Yes | → blocked(permission), or blocked(question) for a question tool. Nothing when Codex [reviews the request itself](prompts.md#requests-that-codex-reviews-itself) |
| PreCompact | Yes | Yes | `processing` when `trigger` is `manual`, else no change |
| PostCompact | Yes | Yes | when `trigger` is `manual` and no turn is open: the `idle` from before the compact, with its time, reason and notice. A compact that began before the end of its turn was written ends that turn with the last answer of the log. Else no change |
| Notification (`idle_prompt`/`permission_prompt`) | Yes | No | `idle_prompt` → idle; `permission_prompt` → blocked(permission), unless blocked(question) |
| SessionEnd | Yes | No | → idle |
| MessageDisplay | Yes | No | none: it writes the [live text](state-contract.md#live-text) |

`PostToolUse` keeps state file mtime fresh during long turns, preventing the stale threshold (15 s) from triggering capture fallback. Also corrects status if `Stop` fired prematurely. Codex `PostToolUse` currently only fires for Bash tool calls.

**No-tool thinking gap.** A turn with no tool calls (pure reasoning / long text generation) fires no `PostToolUse`, so mtime can cross the stale threshold while the agent is still working. The check then reads the transcript and the screen and must not misread it as idle. `isIdle()` matches the rendered pane against the **union of every provider's `idlePatterns`**, so each pattern must be a strong provider-specific prompt glyph (`❯` / `›`) — a loose fallback like `>\s*$` leaks across providers and false-matches stray blockquote/diff/echo lines mid-thinking.

`Notification`, `PreCompact`, and `PostCompact` use the matcher field as a content filter (notification type / compaction trigger) rather than a label, so they are registered with `matcher: "*"` (the same path as tool-scoped events). Lifecycle events are registered with **no** `matcher` at all — `SessionStart` filters on the start *source* (`startup|resume|clear|compact`), so a label there compiles to a regex matching no source and silently disables the hook, while an absent matcher means "match all". Ownership is carried by the hook *command*, not by a matcher; see [architecture.md](architecture.md#hook-installation).

Codex's missing `SessionEnd` is compensated by the exit-trap wrapper (`${YACO_HOME:-~/.yaco}/agent-wrapper.sh`), which deletes the state file on process exit. `StopFailure` absence is benign — both `Stop` and `StopFailure` map to `idle`.

**Stop debounce.** Per the legacy contract preserved from the shell hook, `Stop`/`StopFailure` events go through a 120 ms re-check window before applying the `idle` transition. If the state file mutated during the pause (typically because the next turn's `UserPromptSubmit` already wrote `processing`), the late Stop is dropped. Implemented in `src/lib/core/agent/hook-event.ts#runHookEventForSession`.

-> See: [architecture.md](architecture.md#exit-trap-wrapper)

## Adding a Provider

1. Add its `{id, label, executable}` to `src/lib/core/agent/provider-catalog.ts`.
2. Add a `TuiProvider` adapter at `src/lib/core/agent/providers/<id>.ts`.
   `command` + `detection` + `sessionId` are required; `hooks`, `terminal`,
   `output`, and `projectMove` are optional (a provider can start as
   a usable tmux-backed TUI and gain richer reconstruction later).
3. Register it in `src/lib/core/agent/providers/index.ts`, and in the registries of
   `history.ts`, `message-read.ts`, `summary-read.ts`, `transcript.ts`, `composer.ts` and
   `input-box.ts` beside it.
4. Add browser presentation metadata (icon, contrast floor, OSC suppression,
   `canStart`) in `app/ui/src/lib/providerUi.ts`.

Start/status/rename/whoami/lifecycle/tmux, install/doctor, project move, and the
app boundary all read the registry, so no per-call-site provider branch is
needed.

## Provider Shortcuts

- Top-level: `yaco claude [args...]` / `yaco codex [args...]` is shorthand for `yaco agent start <provider> [args...]`. The dispatcher recognizes the provider name as the area token and delegates to `runStart`.
- Mid-layer: `yaco agent claude ...` is REJECTED with USAGE (exit 2). The canonical form is `yaco agent start <provider>`.
- Passthrough split: in `start`, `--json` binds only before a standalone `--`; `--name`, `--wait` and `--timeout-ms` bind at any place. All other tokens go to the provider as they are.
- Precheck: `start` refuses a provider whose `executable` is not on `$PATH` — `CliError(ENV)`, exit 3, before any state file or tmux session exists. It is the same `which` behind `doctor`'s `providers` check. Anything else the provider rejects (a forwarded mistyped flag included) can only be reported after it exits, from the pane the wrapper salvages. -> See: [lifecycle.md](lifecycle.md#bootstrap-failure-what-start-can-name-and-what-only-the-provider-can)

An empty prompt opens an idle session (no initial task).

For Codex, the runtime syncs the provider title with `/rename <handle>` for both explicit and default names by enqueueing the slash command after bootstrap readiness. The title sync is best-effort and does not wait for settle before `start()` returns. With a start prompt, it waits for the hook of the turn: before that, an idle screen can be the startup composer, and Codex holds an Enter there until no turn runs. Then `/rename` would stay in the input box for the whole first turn, and each `send` would be refused. Without that hook, an idle screen counts after 10 s. An argument is a prompt when it is neither a flag nor the value of one (`valueFlags` of the adapter). Codex placeholder prompts are recognized by their dim ANSI style rather than by placeholder wording; busy turns or occupied composers queue a detached helper that waits until the input clears. For Claude, the runtime injects `--name <handle>` into the launch command when no explicit name is provided, so default word-based names are persisted natively.

Slash commands are delivered through tmux bracketed paste followed immediately by `Enter`. Raw character-by-character `send-keys` can race slash-command autocomplete, causing partial commands such as `/rename` to be interpreted as another command while the remainder stays in the composer.

For Codex, an unnamed empty start can stay `pending:awaiting-first-prompt` until a real prompt creates a thread. The `/rename` may resolve the thread earlier, but that timing is not guaranteed.

## Resume

Both flag form (`--resume <id>`) and positional form (`resume <id>` as leading arg) are accepted. The runtime canonicalizes per provider:

| Provider | User writes (any form) | Resulting agent CLI |
|----------|----------------------|---------------------|
| Claude | `yaco claude --resume <id>` or `yaco claude resume <id>` | `claude --resume <id>` (flag) |
| Codex | `yaco codex --resume <id>` or `yaco codex resume <id>` | `codex resume <id>` (subcommand) |

When resuming with `--name`, Codex submits `/rename <handle>` after ready (same as fresh starts) as best-effort provider-title sync. If the slash command is sent immediately, startup waits for it to settle; if user input already occupies the prompt, startup queues the input-gated helper and returns. The `sessionId` is written to the state file immediately (no polling needed).

Real-agent integration tests verify that the stored UUID `sessionId` works with both `claude --resume <id>` and `codex resume <id>`.

Codex sessions explicitly export `COLORTERM=truecolor` before launch so the provider sees a truecolor hint even when running under tmux. The runtime starts the detached `tmux pipe-pane` OSC 10/11 color responder when the provider adapter declares `terminal.respondToColorQuery` (Codex does), gated by that adapter flag rather than a hard-coded provider check. There is no fixed launch delay, so the responder attaches best-effort right after `tmux new-session`; it watches the pane for the real OSC 10/11 query bytes and replies with `tmux send-keys -H`.

-> See: [src/lib/core/agent/providers/index.ts](../../../cli/src/lib/core/agent/providers/index.ts) (registry), [providers/claude.ts](../../../cli/src/lib/core/agent/providers/claude.ts), [providers/codex.ts](../../../cli/src/lib/core/agent/providers/codex.ts)

## Provider Output & Reply Streaming

A provider may declare an optional `output` capability (`ProviderOutput` in
`src/lib/core/agent/providers/types.ts`) so YACO can reconstruct turn-scoped
reply events from the provider's persisted JSONL log. Claude and Codex both
declare it (`src/lib/core/agent/providers/output.ts`). A provider without
`output` falls back to `capture` (rendered-pane snapshot).

Two CLI surfaces drive it (consumed by `app/server`, so provider-home reads stay
under `cli/`):

```text
yaco agent output-cursor <name> [--json]
yaco agent output-follow <name> [--cursor <token>] [--offset <bytes>] [--json]
```

- **`output-cursor`** resolves the session's current log into an **opaque**
  cursor `{ token, offset, sourceMtimeMs }`. `token` is `oc1_<base64url>` of
  `{provider, sessionId, path}` — app/server stores and round-trips it but must
  not parse it or derive a path from it.
- **`output-follow`** is a persistent NDJSON **stdout stream** (not the single
  `{ok,data}` envelope): it tails the log and writes one frame per line, then
  the process exits. One provider turn is one `output-follow` subprocess that
  polls internally — not one subprocess per poll.

Frame shapes:

```json
{"type":"event","event":{"kind":"interim|question|final","text":"..."},"nextOffset":1234}
{"type":"end","reason":"final|max-lifetime|error","nextOffset":2201}
```

Contract details:

- The shared follower (`followOutput`, in `providers/follow.ts`) owns `stat`,
  byte-range reads, byte-space partial-line buffering, and offset advancement.
  Providers only `resolveCursor` and `classifyLine`. It is a *sibling* of
  `output.ts`, not part of it: it polls, and a polling loop is banned from every
  exported closure — while `output.ts` is reached from the exported message read.
  -> See: [exports.md](exports.md#the-rules)
- `classifyLine` returns **at most one** `AgentOutputEvent` per complete line
  (`AgentOutputEvent | null`), so each event maps to a unique `nextOffset` and
  no same-line event is lost across a reconnect. Claude folds lead-in text into
  the single `question` event.
- Codex writes an agent message under **two** rollout envelopes: a flat
  `event_msg/agent_message` payload, and an `event_msg/item_completed` payload
  wrapping an `AgentMessage` item whose text is split into `content[]` blocks.
  The `phase` (`final_answer` / `commentary`) and the text are the same two
  facts in both, so `classifyCodex` reads either into one shape and classifies
  once. A payload shape the classifier does not recognise yields no `final` at
  all, which reads downstream as `agent wait` hanging to its lifetime cap and an
  empty Codex idle notice — not as a parse error.
- `nextOffset` is the byte offset just past the consumed line; pass it back as
  the next `--offset` to resume without replay.
- **Termination:** first `final` event, a defensive **max-lifetime** cap
  (default 30 min, override `YACO_OUTPUT_FOLLOW_MAX_MS`), caller abort
  (SIGTERM/SIGINT), reader `EPIPE`, or a read `error`. `timeout` is never a
  provider event — the app owns stream timeout and the AskUserQuestion Escape
  side effect; the CLI only emits the `question` event.
- **Input validation (before any frame, normal error envelope):** a strict
  allowlist parser accepts only the handle plus `--cursor`/`--cursor=`,
  `--offset`/`--offset=`, and `--json`. Any other flag (including generic agent
  flags) → `USAGE`. `--offset` must be a non-negative integer (split or equal
  form) → else `USAGE`. A `--cursor` value must be present, non-empty, and not
  flag-like → else `USAGE`; a well-formed token that doesn't match the session's
  provider/sessionId → `INVALID`; one whose log the session has left (a Codex
  rewind) → `CONFLICT`. `--help`/`-h` is honored only as a standalone
  help request.

-> See: [src/lib/core/agent/providers/output.ts](../../../cli/src/lib/core/agent/providers/output.ts), [src/lib/core/agent/providers/follow.ts](../../../cli/src/lib/core/agent/providers/follow.ts), [src/commands/agent/output.ts](../../../cli/src/commands/agent/output.ts)

## Message Inventory

Where `output` is turn-completion only (final/question text, dropping
thinking/tool_use/tool_result), the message reader
(`ProviderMessages`, registered in `src/lib/core/agent/providers/message-read.ts`) is a **full
inventory**: every message in the session log as a normalized row with a stable
index. Claude and Codex both have one
(`src/lib/core/agent/providers/messages.ts`); a provider without it → `INVALID`.
It serves `agent messages` so an orchestrator can navigate a session's history
without PTY `capture` (debug-only) — the structured **final** message still
comes from `wait` / `--wait`.

The read itself is **shared, not command-owned**. `readMessageRows(session,
filter)` in `providers/message-read.ts` does one read of the log, indexes every
message, and returns the rows a filter keeps; the command adds only the
projections (`--meta`, `--index`, `--summary`, rendering). `app/server` calls the
same function in process through `yaco-cli/core/agent/messages`, so the
filtering and index semantics have exactly one implementation. `/messages` still
spawns: it is one child rather than `1+n`, and what it returns is the command's
own text rendering, which lives in the command layer.
-> See: [read-path.md](read-path.md), [exports.md](exports.md), [../app/backend/libs.md](../app/backend/libs.md)

```text
yaco agent messages <name|id> [--role r] [--type t[,t]] [--range a..b] [--last n] [--full|--preview[=N]] [--ts] [--json]
yaco agent messages <name>  --index <i>          # full message; i may be negative (-1 = last)
yaco agent messages <name>  --role assistant --type text --index -1   # the last one of these
yaco agent messages <name>  --summary            # constant-size session shape + prompt landmarks
```

- **Which session.** A live handle first. Else a session that has ended: an id, or its
  first 8 or more characters, of any project, or a name (title) in the project of the
  cwd. A name or prefix of more than one session is `CONFLICT` with the ids.
  `providers/session-logs.ts` finds a log by the id in its file name; for an id in two
  Claude folders it takes the log written last, and of a Codex session that was rewound
  the newest log only. `app/server` reads live sessions only.
- **`--summary`** is the orientation entry for a large session: total, role/kind
  histograms, `tool_use`-by-name counts, the empty-row count, total chars, and
  the **prompt landmark indices** (real user messages — `role:user` minus
  tool_results). Constant size regardless of session length — read it first,
  then `--range`/`--index` into the part you want.
- **`--meta`** (default) lists lean rows `{index, role, types, chars}` — a
  token-cheap table of contents. `chars` is the budget signal. `--preview[=N]`
  (default 100), `--full` (the complete text, also in JSON as `text`) and `--ts` are opt-in.
  Filters `--role` / `--type` (prefix-matches
  `tool_use` → `tool_use:Bash`; with commas a list) / `--range a..b` (inclusive, open ends and
  negative bounds; `-20..` = last 20 of all messages) / `--last n` (of the rows that the
  other filters keep) select which rows are **shown without
  changing an index**.
- **`--index <i>`** returns one `MessageFull` `{index, role, types, chars, ts,
  text}`; text mode prints `text` raw. A negative `i` can have `--role` and `--type`: it
  then counts from the end of the rows that they keep.

Contract details:

- **Frozen index.** A row's `index` is its 0-based ordinal in the kept-row
  sequence. Inclusion is keyed only on a coarse discriminator — Claude
  `user`/`assistant` non-sidechain lines, Codex non-developer `response_item`s —
  never on the fine-grained block/payload kind. Unknown kinds reconstruct to a
  generic `[<type>]` placeholder row, so enriching reconstruction never shifts
  historical indices. Stability is for the **resolved physical log file** under
  this frozen policy.
- **Reconstruction** joins block segments with `\n`; `chars = text.length`;
  `preview = collapseWhitespace(text).slice(0, N)`. Path resolution reuses the
  `output` log-path helpers (`resolveClaudeLogPath` / `resolveCodexLogPath`)
  and the pending-session guard.
- **Event-loop and memory budget.** The log is read in chunks of 256 KB (`readLines` in
  `providers/output.ts`) with a yield between them, and `--role` /
  `--type` are applied as it goes so only kept rows are materialized. Bytes, not
  lines: a real 38 MB log here is 854 records, sixteen of them over a megabyte.
  What that cannot bound is one record's own parse — measured 2 ms for a 1.36 MB
  record. -> See: [test/bench/message-read-bench.mjs](../../../cli/test/bench/message-read-bench.mjs)
- **Text rendering** is compact (single-letter role, human-readable `chars`,
  first-absolute-then-relative `--ts` deltas with a multi-day date prefix);
  `--json` stays exact (absolute ISO `ts`).
- **Errors:** invalid/traversal handle → `USAGE`; no live session → `NOT_FOUND`;
  unknown provider / no `messages` capability → `INVALID`; pending session or
  deleted log → `NOT_FOUND`; other read failure → `IO`. `--index` out of range →
  `NOT_FOUND`.

-> See: [src/lib/core/agent/providers/messages.ts](../../../cli/src/lib/core/agent/providers/messages.ts), [src/lib/core/agent/providers/message-read.ts](../../../cli/src/lib/core/agent/providers/message-read.ts), [src/commands/agent/messages.ts](../../../cli/src/commands/agent/messages.ts)

## Session Summaries

A summary is the label a live session is recognized by in the session list: the
**first meaningful** user message in its provider log, collapsed for display by
the rules `prompt-label.ts` also applies to history rows. The summary of a
compaction and the text of a skill (`isCompactSummary`, `isMeta`) are no messages of
the user. `log-label.ts` scans the log, for this read and for History.
A label is one line of at most 1000 characters, then `…`, here and in History. `yaco agent
messages <name> --index 0` gives the complete prompt.

`readSessionSummaries(targets)` in `providers/summary-read.ts` is the one
implementation. `yaco agent summaries --path <p>` enumerates the project's state
files and hands them in; `app/server` hands in exactly the sessions its cache is
missing, in process through `yaco-cli/core/agent/summaries`. Sessions are
explicit inputs, which is what keeps the module clear of the state-file
enumeration an exported closure may not reach, and what makes two concurrent
calls on different projects structurally unable to cross.

```text
yaco agent summaries --path <project-path> [--json]     # handle  label, one line per session
```

Per provider, in order, stopping at the first label:

| Provider | Source |
|---|---|
| claude | the session's project JSONL; for a conversation that Claude moved to its daemon, the one before the move until the new one is there, as in Chat |
| codex | `state_5.sqlite` `first_user_message` → one rollout per day, newest day back → the `title` column |

Codex auto-renames the thread `title` to the YACO handle on start, so the title
is a name echo and only ever the last resort.

**The scan is bounded, and that is the whole reason it may run in the server.**
A provider log is input-sized — 38 MB at the top of the local corpus — and the
reader it replaced decoded and parsed all of it to find a label that is almost
always in the first record. The scan reads 256 KB at a time, parses only
complete records, yields between steps, and stops at the first label. Because
`firstMeaningfulMessage` judges each text independently of the ones around it,
stopping early is the same answer, not an approximation.

Two things it does **not** answer identically, both deliberate:

- **A record over 4 MiB is skipped undecoded.** Chunking bounds the scan but not
  one record: decode + `JSON.parse` + collapse is ~2 ms per MB in one
  uninterruptible go, so a 36 MB record is ~73 ms — two to three times the whole
  subprocess route it replaces. Across the 300 largest local logs (1.15 GB) the largest
  record of any kind is 4.15 MB and the largest *user* record — the only kind
  that can be a label — is 0.85 MB.
- **Codex rollout search is the whole `YYYY/MM/DD` tree**, not the eight days the
  previous private walk covered, and it continues to the next day when a rollout
  yields no label. A day contributes its first file by name — a label is the opening
  prompt, unlike `resolveCodexLogPath`, which takes the newest — so the only sessions this reaches
  that the old walk did not are ones whose prompt sits in an older day's rollout.

Net, a Codex session gains a label where an older rollout holds its prompt, and
loses one where the prompt is a single record over the cap. Neither is
"strictly more": they are two independent changes in opposite directions, and
the local corpus contains an instance of neither (611/611 labels are identical
to the implementation this replaces).

-> See: [exports.md](exports.md) (the eligibility rules and the one judged
`node:sqlite` admission), [read-path.md](read-path.md) (what this cutover
measured and how to roll it back), `test/bench/summary-stall.ts` (the starvation
bound and the query's own measurement).

## Input Box

`providers/input-box.ts` finds the open input box in a capture of the **visible** pane
with its escape sequences, and reads what it holds. A dialog, a picker or another view
takes the place of the box, so "a box is open" also says that no dialog has the keys.
It recognizes the box, never a dialog: a dialog that nobody recorded has no box either.

| | Claude | Codex |
|---|---|---|
| Where | between the last two rules that start in column 0 | from the last prompt glyph in column 0 |
| Prompt | the first line starts with `❯`, or `!` in shell mode. A tall draft scrolls it away; then the upper rule says `↑ N more` | `›` or `!` with a style of its own. The selected row of a dialog, and an old message, share one style with their glyph |
| Below it | indented lines only | indented lines, or a rule: Codex draws rules around the box when it does not know the background colour of the terminal, as in a new detached session |

The box of the agents view of Claude does not count: a text there starts a new agent. Its hint
(`describe a task for a new session`) tells it while the box is empty, and `enter to create` in
the footer while it holds text. No other word of the footer is used: they change with the width, the settings and the
background work, and a tall draft hides them. The recorded screens are in
`cli/test/fixtures/screens/{box,dialog}/`; add one there when a TUI update changes its look.

Text that the TUI shows in an empty box differs from typed text only in style, which is
read at the first character of the text: dim or gray for Claude, dim for Codex, whose
typed text has an explicit colour. Shell mode counts as typed text.

| Function | Answer | Consumer |
|---|---|---|
| `inputBoxOpen` | keys go to the box, whatever it holds | [the send guard](state-contract.md#send-guard) |
| `isInputEmpty` | a box is open and holds no typed text | internal slash commands, `agent start` |
| `hasTypedInput` | a box is open and holds typed text | `agent send`, the app after a Stop |
| `inputImageMarks` | how many image marks are in an open box; 0 without one | [the send guard](state-contract.md#send-guard) |
| `showsDraft` | the box holds a text and nothing else, without a look at spaces. Of a draft that is scrolled, it compares the end, and no line before may end in the same way: else the screen can be older than the last paste. A path in the first line can show as an image, and a command with a hint after it. Without an upper rule, all that the pane shows must be the end of the text (20 characters or more) | [the send guard](state-contract.md#send-guard) |
| `suggestedReply` | the next prompt that Claude suggests; not `Try "…"`, not the queue hint, not a text cut off with `…` | the app |

A screen with no box is neither empty nor typed. A Codex draft that starts with two
blank lines reads as empty.

## Menus

`providers/menu.ts` (`readMenu`) reads a menu or panel of the TUI that no hook reports, such as `/usage`: the input box is away and the screen is not empty. Null means that the box is open. `closes` is true only when the last rows say that Escape closes it: `esc to close`, `esc close`. "esc to cancel" is not enough, because permissions, plans, the forms of MCP servers and logins say it, and not all of them have a hook. "esc back" can lead to another menu.

`yaco agent close-menu <name>` sends one Escape to such a menu after a fresh look under the send lock, and waits up to 2 s for the input box. Anything else gets no key and a CONFLICT.

The side question of Claude (`/btw`) leaves the box of the main chat on the screen. Its last row, "esc to go back · ctrl+x …" or "esc to stop · ctrl+x …", tells that it has the keys: the box then counts as away.

### Model and effort

`yaco agent model <name>` lists the models that `/model` shows and the efforts; with `--set <model> --effort <effort>` it chooses one **for this session only**. It works the menu of the TUI (`providers/model-menu.ts`, `choose-model.ts`), because no file or flag changes a session that runs.

| Key | Claude | Codex |
|---|---|---|
| a digit, or Enter on a model | makes it the default of all new sessions: never sent | Enter opens the efforts and changes nothing |
| Enter on an effort | | makes it the default: never sent. On the effort that the session has, the menu offers no `s`, and yaco closes it |
| `s` | for this session | for this session, on an effort |

- The menu of Claude has two forms, for the same version: a row names the model ("Haiku 5.5"), or only its family with the model in the detail ("Haiku  Haiku 5.5 · …"). yaco names the model in both.
- Arrows go to the row and to the effort. After each key a new look must show the next known state of the menu, and the session must be idle. Else no key follows, and the answer is a CONFLICT.
- Codex applies a model with a single effort at once, as the default. Its menu does not say which one that is, so yaco takes the number of efforts from `~/.codex/models_cache.json`, and refuses the choice when it has one or is not known.
- "Switch model?" of Claude gets its Enter only when both of its texts name the chosen model and the cursor is on "Yes".
- A model or effort that the menu does not have closes the menu with Escape. Not offered: "More models", "More reasoning…", "Persistent" and "Default (recommended)", which is another row too.
- A look at the menu leaves "Kept model as …" in the log of Claude. So the rows are kept for 24 h in `<YACO_HOME>/cache/models-<provider>.json`, for all sessions. A model that is new after an update or a change of account can be missing for so long, and a list that was read in a narrow pane can be without details; one that is gone is refused.

## Composer

`providers/composer.ts` tells what a message can name: `readComposer(provider, cwd)` gives `{skillPrefix, filePrefix, commands, skills, builtins}`, or null for a provider without rules. A test fails if a registered provider has none.

| | Claude Code 2.1.357 | Codex 0.180.0 |
|---|---|---|
| Skill | `/name` | `$name` |
| File | `@path`, `@"a path"` | `path`, `"a path"`: what its own popup inserts |
| Name of a skill | its folder; a command in a sub-folder is `dir:name` | `name` in the front matter, else the folder. Without a `description` there is no skill |
| Project roots, from `cwd` up to the folder with `.git` (Codex: or with one of `project_root_markers`) | `.claude/skills`, `.claude/commands` | `.agents/skills`, `.codex/skills` |
| User roots | the same in `~/.claude` | `~/.codex/skills` with `.system`, `~/.agents/skills` |
| Plugins, as `plugin:name` | `installed_plugins.json`, if `enabledPlugins` has it | the plugin cache: `openai-curated-remote`, and others that `config.toml` enables. The local `openai-curated` is not loaded when the remote one is there. The manifest can name other folders than `skills` |
| Depth of a `SKILL.md` | 1 folder | 6 folders. Hidden folders are skipped, links are followed |
| Left out | `skillOverrides: "off"`, `user-invocable: false`, a skill with the name of a listed command | what the last matching `[[skills.config]]` turns off, by name or path |

- A skill that two roots reach through a link is listed once. Of two skills with one name, the first root wins, in the order of the table with these exceptions: the user roots of Claude are before the project roots.
- `commands` is a short list of commands that open no menu. `/status` of Codex is not in it: its panel takes the keys of the next message.
- `builtins` has the names of all commands of the TUI. The UI does not list them: they keep a skill with a similar name from the place of a command that the user typed. A name that is missing here costs only that.
- Not listed: the skills that are built into Claude or come from claude.ai, and the folders that a Claude plugin names in its manifest. The user can still type a name.
- Bounds: each folder of a root once, 2000 folders in a root, 2000 skills, 32 open files. A skill gives its first 16 KB. What is not a regular file is not read.
- A settings file that does not parse counts as absent.

**Popups of the TUI.** `agent send` pastes the text and presses Enter. In Codex, a text that ends in a `$` or `@` word opens a popup also for a paste. The popup takes the Enter, and the message stays in the input box. For a session that is `idle` or `processing`, `agent send` adds one space after such a word (`closePopup`), which closes the popup. The log does not have the space. An answer to a question is sent as it is.

## Images

`agent send --image <path>` attaches image files after the text. Measured with Claude Code 2.1.357 and Codex 0.180.0:

- A TUI makes an image of a path only when the path is a bracketed paste of its own. A path in a longer paste stays text.
- When it has read the file, it puts the mark `[Image #n]` in the input. Codex needs less than 0.1 s, Claude up to 9 s for 10 MB.
- Before that, Claude drops an Enter, and two images get their marks in the order in which they are ready.

So `send` pastes the text and one space, then one path at a time, and waits for each mark for up to 20 s. The wait is part of the [send guard](state-contract.md#send-guard): a dialog that opens stops the send. Without the mark it presses no more key and fails with `CONFLICT`; the message is then in the input box. Marks that the user typed are not counted. The text is first, so that a `/command` or `$skill` stays at the start.

Both logs have the marks in the text of the message.

### One record

`transcript-record.ts` reads one record of the log of a session, or of one of its subagents (`agent`), by the offset in the key of an item. It gives null when that log has no record there, and reads no other file. A record above 32 MB is refused: to parse it holds the event loop.

- `readChatText` gives all of an input, an output or a diff that a page has cut (`isCut`). `whole` in `transcript-diff.ts` parses the record without the limits.
- `readChatImage` (`transcript-image.ts`) gives a picture. `images` of a `user`, a `tool_result` or a `pictures` item is their count.

| Log | Picture of a prompt | Picture that the agent read |
|---|---|---|
| Claude | in the record of the prompt, or of the queued prompt, as base64. The TUI can have made it smaller | in the record of the result, when it has only one result |
| Codex | in the message to the model (`input_image`), the record before the `UserMessage` item. That item has only the path of a temporary file, which is not read | in the output of the call: a `pictures` item with all of them, after the `ImageView` items. Codex logs those as the reads end, so nothing says which picture is of which file, and the item does not say it either |

Each search for Codex reads 32 MB at most.

## Chat Transcript

`readChatPage(session, cursor?, onLog?)` in `providers/transcript.ts` reads the chat of a
live session as `ChatItem`s: `user`, `agent`, `assistant`, `thought`, `notice`, `info`, `recap`,
`interrupted`, `turn_end`, `compact_sizes`, `tool`, `tool_result`, `branch`. An `info` is a line beside the
conversation: it starts, ends and answers nothing. `app/server` calls it in process through
`yaco-cli/core/agent/transcript`. Provider differences end in
`providers/transcript-items.ts` (one log line → 0..n items); `transcript-diff.ts` makes
the diffs and clips long text.

It is not `readMessageRows` with a cursor: that reader has absolute indices, which
need a full parse, joins the blocks of a line into one string, and includes the
context that Codex injects.

**Pages.** Cursors are byte offsets, and both ends of a page are line boundaries.
An item's `key` is `<record offset>:<n>`, the same in every read.

| Request | Page |
|---|---|
| no cursor, `before` | backward in 256 KB chunks until 60 items, 4 M characters of items as JSON, byte 0, or 8 MB. A page has at least one record, so a record of any size is passed. `start === 0`: nothing older |
| `before` with `large` | the same until 1000 items, 4 M characters of items as JSON, byte 0, or 64 MB, for a caller that wants much of the log. It is bounded because one record, and what is done with a page in one go, hold the event loop. Longest stall over a whole log, on a busy desktop: 15 to 22 ms (Claude, 461 MB), 30 to 38 ms (Codex, 340 MB, records of 2.9 MB with an image) |
| `after` | everything appended since. It is read in parts of 1 MB (longest stall 11 to 23 ms). Past the end, more than 32 MB behind, or not a line boundary → the newest page. The caller appends when `logId` is unchanged and `start === after`, and replaces all it has otherwise |

`onLog` gets the resolved path (or null) and is awaited before the read, so that a
watch set there misses nothing after the page. The app uses it for its log watch.

A last line without its newline is not consumed. `logId` is the log file's name
without `.jsonl`; offsets of two different ids do not compare. It is null, with no
items, while there is no log. User and assistant text is complete. Tool input and
results above 4000 characters keep the first 2500 and the last 1500, with the count of
what is missing. A diff that is too long loses the middle of its long lines, then
whole lines; its counts are those of the whole change.

**Context.** What a record means can depend on records before it, on an older page.
`transcript-context.ts` finds that in the log, so each item says it whole and pages join
in any order. It looks back from the item until it has the answer: a few records as a rule,
8 MB at most. The limit counts from the item, so each read says the same of it. An item
whose prompt is farther back is shown, and one whose folder is farther back says that it is
not known.

**Left branches (Claude).** The log is a tree. A prompt that was taken back with Escape
before any output, or rewound with a double Escape, stays in it, with all that came of it.
The item where the conversation goes on has `leaves`, the offset of that prompt: all from
there up to the item is not in the context of the agent. Pages contain the left items, and
the caller does not show them.

A record leaves a branch when the nearest record before it that follows the same parent is
a prompt. Special cases:

| Case | Rule |
|---|---|
| tool result, assistant | leaves nothing. Parallel tool calls share parents, and all of them are in the conversation |
| compaction | its parent is `logicalParentUuid`: `/compact` can follow a prompt that was taken back |
| the prompt that starts the first turn (`turnPosition` 1, 1) | leaves the one before it. After a rewind to the first prompt, Claude names the last record as the parent of the new one, as if nothing was left |
| a record without items, such as `session_cron_carry` | an item `branch`, only when it leaves one |

In 2060 logs of 30 days this finds 313 such items and hides no record that a shown one follows.

**Folder.** `folder` is where the agent worked, relative to the folder of the session, and
absent for that one. Claude has it on each assistant record (`cwd`). Codex has it only on a
command (a `file:` URL), so a Codex text has that of the last command before it. It is null
when that command is too far back: real logs have up to 46 MB between the two.

**Codex rollouts.** When the user rewinds, Codex continues the session in a new file,
`rollout-<time>-<sessionId>_<segmentId>.jsonl`, and stops writing to the old one.
`resolveCodexLogPath` returns the newest, so the reader follows, under a new `logId`.
The new file does not repeat the earlier conversation, and the reader does not show
it. A prompt that was stopped before any output stays in the log, and in the Codex
terminal too. The path is not cached, because a cached one would hide the new segment; the
directory walk stops at the newest match (0.3–2 ms for a session of the last week).

**Claude records** (`isSidechain` skipped, but not in the log of a [subagent](#subagents))

| Record | Items |
|---|---|
| `user` string / text blocks | `user`, with the count of its image blocks as `images`; these blocks → `[image]`, or nothing when the text has a mark `[Image #n]`; `<pasted_content>` tags removed |
| `user` with `origin.kind` `peer` | `agent`: a message of the `SendMessage` tool of another Claude session. `from` is `origin.name` and the text is `origin.body` |
| another `user` with `isMeta`, or with `isCompactSummary` | none |
| `user` starting `<command-name>` or `<command-message>` | `user` `/x <args>` |
| `user` starting `<local-command-stdout>` | `notice`, ANSI stripped; none if empty |
| `user` starting `<bash-input>` | `user` `! <command>`: the user ran it with `!` |
| `user` starting `<bash-stdout>` | `notice` with its output and errors, ANSI stripped; none if empty |
| `user` starting `<task-notification>` | `notice` with its `<summary>`; of a subagent also a `subagent_state`, and `finished` with the `callId` when it is done |
| `user` starting `[Request interrupted by user` | `interrupted` |
| `user` `tool_result` block | `tool_result`; with `diff` when `toolUseResult.structuredPatch` has hunks. A new file (`type` `create`) has its content as added lines. `exitCode` when the first line of an error is "Exit code N". With `toolUseResult.agentId`, `.resumedAgentId`, or `.task_type` `local_agent` (a `TaskStop`) also a `subagent_state` |
| `assistant` `tool_use` block of `Bash` | `tool` with the `description` as `summary` and `isDescribed`, else with the command without the `cd`, variables and `set` before it (`command-summary.ts`) |
| `assistant` `tool_use` block of `Agent` (old name `Task`) | `subagent` in place of `tool` |
| `assistant` `text` / `tool_use` / `thinking` block | `assistant` / `tool` / `assistant` when the record has `thinkingDisplay: "updates"` (the text that the terminal shows between tool calls), else `thought`; none without text, which is most of it. With `isApiErrorMessage`, text is a `notice` with `isError`. `AskUserQuestion` gives only the formatted question as `assistant`, and its result an `info` "question → answer" for each question. `ExitPlanMode` gives the plan as `assistant`, and its result an `info` "Plan approved". A result with the words of a user who refused a call also gives an `info` "Refused: …" |
| `attachment` / `queued_command` | as a `user` record with that text; an `origin` of kind `peer` gives `agent`, another one with `isMeta` none. A message taken up mid-turn is logged **only** here; one that waits for the end of the turn is logged only as `user` |
| `system` / `local_command` | as a `user` record with that text |
| `system` / `compact_boundary` | `compact_sizes` when it has the tokens before and after, then the `notice` "Conversation compacted"; no notice for a `/compact`, where the output of the command (`repeatsCompactSummary`) is this notice |
| `system` / `away_summary` | `recap` |
| `system` / `informational` | `info`; none if empty (state of a plugin) |
| `system` / `scheduled_task_fire` | `notice`: it starts a turn |
| `system` / `turn_duration` | `turn_end` |
| `attachment` / `read_truncation_notice` | `info` with the lines that were read |

**Codex records** (`event_msg`; `response_item` repeats them with injected context, and only its pictures are read).
A call is logged when it is complete, so each `tool` has a `tool_result`, if only an empty one.

| Record | Items |
|---|---|
| `item_completed` / `UserMessage`, `AgentMessage`, `Plan` | `user` (with the count of its images), `assistant`, `assistant`; `skill` blocks give nothing. An `AgentMessage` of `request_user_input_async` also has `questions` (`title`, `options`; none for free text only) and its `callId`. The reply to it in the terminal, `<send_user_message_question_reply>`, is `info` "Answered: …" with the `callId` of the questions in `answers` |
| `item_completed` / `Reasoning` | `thought` with its summary; none without one |
| `item_completed` / `CommandExecution` | `tool` (run, without the `bash -lc` wrapper) + `tool_result` with `exitCode` and `durationMs`; error if the exit code is not 0. A declined one has no output or code: its text is the status |
| `item_completed` / `FileChange` | `tool` (edit; file names) + `tool_result` with one `diff` of all files, each under a heading; for several files, `files` has the counts of each. An added or deleted file counts all its lines |
| `item_completed` / `McpToolCall`, `Extension`, `ImageView`, `CollabAgentToolCall` | `tool` + `tool_result`. The data of a generated picture is left out; its path is an argument. A `web.search` is `WebSearch`, `WebFetch` or `Find in page` by its action; one that does not say what it did has the title of its first result. A completed `wait` gives nothing: the rows of the subagents say it |
| `item_completed` / `ContextCompaction` | `notice` "Conversation compacted" |
| `item_completed` / `SubAgentActivity` | `started`: `subagent` and `subagent_state`; `completed`, `interrupted`, `interacted`: `subagent_state` |
| `item_completed` / another type | `info` "Not shown: <type>" |
| `task_complete` | of a failed turn a `notice` with `error.message` and `isError`; `turn_end` when it has `duration_ms` |
| `turn_aborted` | `interrupted` when that is the reason, else `notice` |
| `error` | `notice` with the message and `isError` |
| `response_item` / `custom_tool_call_output`, `function_call_output` with `input_image` | `pictures` with their number |
| `user_message`, `agent_message`, `context_compacted`, `exec_command_end`, `patch_apply_end`, `web_search_end` | up to the first builds of Codex 0.147, as the item of today. No record is logged in both forms. From 0.129 on, a command of that time is only in a `response_item` and is not shown. A turn that was taken back (`thread_rolled_back`) stays |

A path can be a `file:` URL; items have the plain path. Every other record gives none:
bookkeeping, settings, file history, `pr-link`, and old records of subagents in the log of the session. Codex logs a command when it completes, so a running
or interrupted one is not in the transcript.

### Subagents

`subagent` is the start of one: `callId`, `name`, `role`, and `agentId` when the record has it.
`subagent_state` is what it does from there on: `running`, `done`, `failed` or `stopped`, with
`durationMs` when Claude gives it. The caller joins the two by `callId`, then by `agentId`.

| | Claude | Codex |
|---|---|---|
| Name, kind | `description`, `subagent_type` | the end of `agent_path`; the kind is in its own log. The task is encrypted |
| `running` | the result `async_launched`, a `SendMessage` that wakes it up, a notification "is waiting on its own background work" (its status is `completed`) | `started`, `interacted`. After its end a message is most often a follow-up. In rare cases (4 of 646) the thread did no more work, and the log then has no end |
| End | the result of a call in the foreground, or a notification with another summary, or the result of `TaskStop` | `completed`, `interrupted` |
| Log | `<session>/subagents/agent-<id>.jsonl`, with `agent-<id>.meta.json` beside it: `toolUseId`, `description`, `agentType`. One folder also for nested ones | a rollout with its thread id. It starts with a copy of the parent, up to the `ordinal` `subagent_history_start_ordinal`. Codex before 0.147 does not name that place, and the copy is then shown too |

`readChatPage` with `agent` reads that log, in the same pages. `agent` is the id of the
subagent, or for Claude that of the call, because the log of the session has no other id while a
call in the foreground runs. `resolveSubagentLog` finds the file. An id with other characters
than letters, digits, `-` and `_`, one that is not in the folder of the session (Claude), and a
rollout whose first record does not name the session as parent or root (Codex) are `NOT_FOUND`. A page
starts at 0 after the copy of the parent, so nothing is older. Its `context` says nothing of the session.

`readSubagentSteps` gives the last call or text of each subagent, from the end of its log and at
most 8 MB back. All readers of a process share one read of a log that did not grow, and a log
that grew is read back to the last read. With 16 logs of 20 MB that all grow by 50 KB, one look takes 7 ms of CPU,
and 10 ms for four windows at once.

### Messages between agents

`yaco agent send` from inside an agent session puts a mark around the text
(`agent-message.ts`), which both providers log as they log text of the user:

```
<yaco-message from="w-login">
Done. Report: /repo/report-login.md
</yaco-message>
```

The reader gives `{kind: "agent", from, text}` for it, and for the native Claude form.
Only a record that is marks from start to end counts, and each mark is one item: Codex
joins the messages that waited during a compaction. With text of the user before, between
or after them, all of the record is a `user` item. A record that is only a start tag is a message of that agent, marked as incomplete;
a start tag with text and no end stays a `user` item, because the user can have added words to it. A start or end tag in the text of a message is
sent with a backslash, `<\/yaco-message>`, and the reader takes it away. An agent that no session holds is `unknown-agent`. A mark that is quoted in other text
stays text of the user. A forged one changes only how the row looks; it gives no rights.

Claude marks a message that came through its inbox itself: `isMeta`, and an
`origin` of kind `peer`. The readers take our mark out of the words that Claude puts around it, and
such a record starts a turn, as a prompt does.

### The inbox of Claude

`yaco agent start` gives each Claude `--settings '{"crossSessionInbound":"accept"}'` and writes `inbox: true`
in its state. That is for this one session: no settings file changes, and any session of the same user can write to it.
`yaco agent send` from an agent then writes the message to the socket that Claude has for messages of
other sessions (`inbox.ts`), and not into the input box: it meets no draft and no dialog.

- "Sent" means that the log of the session has the whole text as `queue-operation` / `enqueue`. Not
  there after 2 s: `CONFLICT`, and the text is not pasted, because that could make a duplicate.
- The input box stays the way for a person, a slash command, images, the answer of a parent to a
  dialog, Codex, a conversation in the background, a start with `--settings` of the user, a Claude without
  an inbox, a session from before this, a draft for the user (`--draft`), and what yaco itself sends (`ask-parent`,
  `continue`, the prompt of a schedule: Claude tells the agent that a message in its inbox is not of its user).
- The way back: `touch ~/.yaco/inbox-off` sends all through the input box again, at once, and later
  sessions start without the setting.
- Claude documents the socket and the setting, but not the form of a message. Measured with 2.1.358.

### Session state

Each page has `context: { model?, effort?, tokens?, mode?, place?, background?, process? }`: what its
records change, the newest last. An absent field did not change. The rules are in
`providers/session-context.ts`.

- `tokens` is `{ used, window, left }`, or null after a compact until the next answer.
  `left` is the percent that the TUI shows, and is null when the window is not known.
- `mode` is `{ text, tone }` with the words of the TUI. It is null for the default mode, and
  after a resume until the first prompt.
- `place` is `{ path, branch }`, `background` is a count for each kind, and `running` says for each task what it is: `{kind, description?, command?}`. Each is null when
  it is not known. `process` names the process of the agent: a caller that holds a page of
  another one drops its `mode`. `compacting` says that a compaction runs. These are as they are at the read, so the newest page and
  each poll have them, and an older page has not.

| | Claude | Codex |
|---|---|---|
| model, effort | `assistant` record: `message.model` ("Opus 5.6"), `effort`. After a change by hand: the answer of `/model` or `/effort` | `turn_context`. After a change by hand: `thread_settings_applied` |
| used | input + cache creation + cache read tokens of `message.usage` | `total_tokens` of `last_token_usage` in `token_count` |
| window | the auto-compact window in `~/.claude/settings.json`: `modelSettings.<model id>.autoCompactWindow`, else `autoCompactWindow`. A value below 100,000 counts as not set. The log does not have it | `model_context_window` in `token_count`, the effective value of the session |
| left | `1 - used / window` | the same after 12,000 tokens are taken from both: the TUI counts a new session as 100% |
| compact | `compact_boundary` makes the number null | `compacted` makes the number null; a `token_count` with the new one follows |
| mode | `permissionMode` of a prompt, and of a `permission-mode` record after a change during a turn. `bypassPermissions` "bypass permissions on", `dontAsk` "don't ask on", `acceptEdits` "accept edits on", `auto` "auto mode on", `plan` "plan mode on". A change by Shift+Tab is only in the footer until the next prompt (`shownMode`) | `sandbox_policy.type` of `turn_context`: `danger-full-access` "Full Access", `read-only` "Read Only"; the plan mode, "Plan mode", comes before both. After a change by hand: `thread_settings_applied`. The footer of the TUI names the sandbox too, whatever the approval policy |
| folder | `cwd` of each record: a `cd` of the agent changes it | `cwd` of `turn_context`: a `cd` in a command does not change it |

**Folder and branch.** `providers/session-place.ts` reads the branch from `.git` (a folder,
or a file that names one) and its `HEAD`, on each read and with no process. No branch
checked out: a short commit. No repository, a folder that is gone, or the reftable format:
no branch. A poll that brings no folder looks back for the last one, 8 MB at most; behind that the
place is not known.

**A resume** goes on in the same log, but the new process starts in the folder of the
session, with a mode of its own. So a folder that was logged before the session was created
gives way to `sessionPath`, and the mode is not known until the next prompt.

Subagent records and `<synthetic>` answers change nothing.

**The window is a setting, not the limit of the model**, and is never guessed: without one
there is no `left`. A window from `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, `--autocompact`, or
project or managed settings is not seen. Claude Code caps a setting at the limit of the
model; the reader does not know that limit.

**The newest page** scans on behind its items while the model, the number, the mode or the
folder is missing, because a long Codex turn names them only at its start. It is one scan with one budget of
8 MB. When that ends, the page has what was found.

-> See: [src/lib/core/agent/providers/transcript.ts](../../../cli/src/lib/core/agent/providers/transcript.ts), [src/lib/core/agent/providers/transcript-items.ts](../../../cli/src/lib/core/agent/providers/transcript-items.ts), [exports.md](exports.md)

## Project Move

`yaco project move <old> <new>` rekeys cwd-keyed metadata after a project moves
on disk. The generic mover (`src/lib/core/project/move.ts`) owns **only**
YACO-owned state — session-state `sessionPath` and the `projects.json` registry —
and aggregates **opaque** per-provider plans by iterating the registry. It never
inspects a provider's storage schema or payload shape.

A provider may declare an optional `projectMove` capability
(`ProviderProjectMove` in `src/lib/core/agent/providers/types.ts`,
implemented in `src/lib/core/agent/providers/project-move.ts`). Each adapter owns
its own private rewrites:

- **Claude:** `~/.claude/projects/<encoded-cwd>/` directory rename + per-file
  JSONL `cwd` rewrite. In a log that moves, the records from the moved folder and from
  all folders below it change, in each mode. The rewrite preserves each file's mtime (it
  gives the order of the logs of one session, and the history uses it for a log without a time). The logs
  change first and the folder moves last, so a second run completes a move that stopped. Into a folder
  that is there go all files that it does not have, also the memory; the command names those that stay.
- **Codex:** `~/.codex/sessions/.../rollout-*.jsonl` `cwd`, `~/.codex/config.toml`
  `[projects."<path>"]` section rename (removal when the new one is there), and `~/.codex/state_5.sqlite`
  `threads.cwd` (+ `agent_path`) in one transaction.

Contract (`ProviderProjectMove`):

- `plan(inputs) → ProviderMovePlan | null` — side-effect-free; returns `null`
  when the provider has no hits. `ProviderMovePlan.payload` is provider-specific
  but **serializable**: the mover persists it in dry-run JSON and passes it back
  to the same adapter for `apply`/`renderText` without reading it. Every array in
  a plan — the mover's own rows and each payload's — is **ordered by the data**,
  because `--json` serializes the plan verbatim and the dry-run report prints it
  row by row. -> See:
  [architecture.md#read-ordering](architecture.md#read-ordering).
- `liveWriters(plan) → handles` (optional) — sessions that hold a log of the plan open. Without `--force`
  the command refuses with `CONFLICT` and names them.
- `apply(plan) → counts` — performs the mutations and returns the real applied
  counts (e.g. codex threads = rows actually updated).
- `renderText(plan) → lines` — the provider's dry-run/apply detail section.
- `countRows` — the provider's legacy count-table rows (`{ key, label }`), e.g.
  Claude `{claudeProjects → ~/.claude/projects}`, Codex
  `{codexSessions → ~/.codex/sessions}`, `{codexConfig → ~/.codex/config}`,
  `{codexThreads → ~/.codex/state_5}`.

**Command boundary preserves the legacy surface.** Although provider plans are
opaque/nested internally, `MoveCounts` stays the flat legacy shape
(`{ sessions, registry, claudeProjects, codexSessions, codexConfig,
codexThreads }`) and the text count table keeps its historical labels — both
rendered even when a provider has zero hits. The labels and keys come from each
provider's `countRows` (provider-owned), so the command iterates the registry
rather than hard-coding provider knowledge. `ProjectMoveInputs.providerHomeOverrides`
(keyed by provider id) is the test seam for provider homes — the shared inputs
type does not grow `claudeHome`/`codexHome`. Dry-run displays plan counts; a real
apply displays apply counts (matching the historical plan-vs-apply split).

-> See: [src/lib/core/project/move.ts](../../../cli/src/lib/core/project/move.ts), [src/lib/core/agent/providers/project-move.ts](../../../cli/src/lib/core/agent/providers/project-move.ts), [src/commands/project/move.ts](../../../cli/src/commands/project/move.ts)

---

## Claude Assumptions (C1-C13)

| # | Assumption | Source | Code Location | Guard Test | If Violated |
|---|-----------|--------|---------------|------------|-------------|
| C1 | idle prompt is `❯` (U+276F) followed by NBSP+text or whitespace | TUI observation; Claude UI added a placeholder hint after `❯` separated by U+00A0 in 2026-05 — naive `❯\s*$` regex fails | `src/lib/core/agent/providers/claude.ts` (regex `/^❯\s/m`) | providers.test.ts: NBSP placeholder regression | waitForReady falls back to hook signal; if hook also broken → 30s timeout |
| C2 | shows "esc to interrupt" or a timer such as "(5s ·" when busy | TUI observation | `src/lib/core/agent/providers/idle.ts` (BUSY_PATTERNS) | agent-lifecycle: send→processing | isIdle false positive, status/list reports idle too early |
| C3 | hooks in `~/.claude/settings.json` | Claude docs | `src/lib/core/agent/lifecycle.ts#ensureClaudeHooks` | agent-lifecycle: processing→idle | hooks inactive, capture-only fallback |
| C4 | 12 hook events (SessionStart/UserPromptSubmit/Stop/StopFailure/PreToolUse/PostToolUse/PostToolUseFailure/PermissionRequest/Notification/PreCompact/PostCompact/SessionEnd) | Claude docs (code.claude.com/docs/en/hooks) | `src/lib/core/agent/lifecycle.ts` (CLAUDE_HOOK_EVENTS) | hook-event.test.ts: applyHookEvent transitions; hooks-install.test.ts: install + idempotent overwrite | missing event → status stale until the 15 s check |
| C5 | SessionStart delayed until first prompt | R1 tested | `src/commands/agent/start.ts` ready→idle compensation | status detection: no-prompt start asserts idle | if Claude fires at boot → no impact (idempotent) |
| C6 | session file at `~/.claude/sessions/<pid>.json` | reverse engineering | `src/lib/core/agent/session-id.ts` | agent-lifecycle: sessionId not pending | sessionId fails, falls back to PENDING |
| C6a | `parkedJobId` in the session file, `resumeSessionId` in `~/.claude/jobs/<id>/state.json`, and `claude stop <id>` | live QA 2.1.358, 2026-12-24 | `src/lib/core/agent/claude-job.ts` | claude-job.test.ts | a session that moved to the background keeps the id of its old log |
| C7 | session file has `{pid, sessionId, name}` | reverse engineering | `src/lib/core/agent/session-id.ts` | agent-sync: rename verifies name field | name sync verification fails (multmux doesn't depend on this field) |
| C8 | `--name` sets session name | Claude docs | `src/lib/core/agent/providers/claude.ts` | agent-lifecycle: session file name === handle | if Claude ignores --name → handle still correct |
| C9 | `--resume <uuid>` restores session | Claude docs | `src/commands/agent/start.ts` | agent-sync: capture after resume contains token | resume fails |
| C10 | `--dangerously-skip-permissions` skips confirmation | Claude docs | `src/lib/core/agent/providers/claude.ts` | all Claude tests implicitly depend | the trust dialog opens, and `startupInterstitials` answers it |
| C11 | `env -u CLAUDECODE` prevents nesting conflicts | observation | `src/lib/core/agent/providers/claude.ts` | **none** | nesting anomaly (low risk) |
| C12 | hook stdin is `{hook_event_name, session_id}` | Claude docs | `src/lib/core/agent/hook-event.ts#applyHookEvent` | hook-event.test.ts: end-to-end stdin/state-file | hook silently fails, capture fallback |
| C13 | Bash/PowerShell tool subprocesses expose `CLAUDE_CODE_SESSION_ID`, matching YACO state `sessionId` | Claude docs + live QA 2026-06-05 (`qa-claude-whoami`) | `src/lib/core/agent/whoami.ts` | whoami.test.ts: session-id fallback; live QA: `env -u TMUX_PANE yaco agent whoami --json` | `whoami` still resolves via `TMUX_PANE`; session-id fallback fails outside tmux pane env |

## Codex Assumptions (X1-X19)

| # | Assumption | Source | Code Location | Guard Test | If Violated |
|---|-----------|--------|---------------|------------|-------------|
| X1 | idle prompt is `›` (U+203A); a selected menu row is `› <n>. ` | TUI observation (0.180.0) | `src/lib/core/agent/providers/codex.ts` | agent-lifecycle: start→idle; `providers.test.ts`: Codex menu cursor (captured pane) | waitForReady timeout, or a startup dialog reported as `idle` |
| X2 | does not accept `--name` flag | tested | `src/lib/core/agent/providers/codex.ts` | codex name sync: /rename verification | stripNameFlag harmless but redundant |
| X3 | accepts `/rename <name>` when delivered via input-gated bracketed paste + Enter | tested | `src/commands/agent/start.ts`, `src/commands/agent/rename.ts`, `src/lib/core/agent/tmux.ts` | explicit rename integration verifies "Thread renamed"; `providers.test.ts` covers empty-input detection; `tmux.test.ts` enforces bracketed paste | provider title may lag or remain unsynced; YACO handle remains authoritative |
| X4 | hooks in `~/.codex/hooks.json` | Codex docs + source (codex-rs/hooks) | `src/lib/core/agent/lifecycle.ts#ensureCodexHooks` | agent-lifecycle: processing transition | hooks inactive |
| X5 | 8 hook events (SessionStart/UserPromptSubmit/PreToolUse/PostToolUse/PermissionRequest/PreCompact/PostCompact/Stop); PreCompact/PostCompact present in source but not yet in public docs | Codex source (`codex-rs/hooks/src/schema.rs`) confirmed via codex-hooks-research session 2026-05-10 | `src/lib/core/agent/lifecycle.ts` (CODEX_HOOK_EVENTS) | hook-event.test.ts: applyHookEvent transitions | fewer → reduced status updates |
| X6 | hooks synchronous (async=false) | Codex limitation | `src/lib/core/agent/lifecycle.ts#yacoHookGroup(event, false)` | hooks-install.test.ts: async flag verification | could switch to async |
| X7 | Stop hook reliable enough to drive status→idle and idle final-message notice | R1 tested → P5 retested; notice path covered 2026-06-22 | `src/lib/core/agent/hook-event.ts#idleFinalMessage` | hook-event.test.ts: Codex idle final_answer notice | status stays processing or idle notification has no Codex message |
| X8 | hooks-review screen is change-sensitive (shows only when an enabled unmanaged hook is new/changed; trust keyed per-hook hash under `[hooks.state]`) | Codex source (`startup_hooks_review.rs`, `hooks/src/engine/discovery.rs`) | `src/commands/agent/start.ts` (guard path), `src/lib/core/agent/lifecycle.ts#codexHooksAllYacoOwned`, `src/lib/core/agent/providers/codex.ts` | `test/trust-gate.test.ts` (gate + guard path) | foreign/unverifiable hook set → `blocked(trust)`, user reviews manually |
| X8 | requires `-c features.hooks=true` | Codex CLI feature list | `src/lib/core/agent/providers/codex.ts` | all Codex tests implicitly depend | hooks inactive |
| X9 | `suppress_unstable_features_warning` in config.toml | Codex docs | `src/lib/core/agent/lifecycle.ts#ensureCodexHooks` | **none** | warning text disrupts idle detection |
| X10 | session data in `~/.codex/state_5.sqlite` | reverse engineering | `src/lib/core/agent/session-id.ts` | agent-sync: sessionId recovered after repair | SQLite fails, rollout scan already succeeded or stays PENDING |
| X11 | SQLite `threads` table has `id`, `cwd`, `created_at` (no PID column); rollout scan is primary, DB is fallback | reverse engineering DB (2026-04-11: `logs` table dropped in migration #23; priority reversed to rollout-first for ms-precision concurrency safety) | `src/lib/core/agent/session-id.ts` | session-id.test.ts: SQL validation | query empty, sessionId stays PENDING |
| X12 | rollout files at `~/.codex/sessions/YYYY/MM/DD/`; a final answer is `phase="final_answer"` under **either** `event_msg.payload.type="agent_message"` (flat, `message` string) or `event_msg.payload.type="item_completed"` with `item.type="AgentMessage"` (text in `content[]` blocks discriminated by `type="Text"`) — every local rollout from 2026-08-07 uses the second | reverse engineering | `src/lib/core/agent/session-id.ts`, `src/lib/core/agent/providers/output.ts#resolveCodexLogPath` | agent-output.test.ts: Codex final parser; hook-event.test.ts: Codex idle notice | sessionId stays PENDING, output streaming fails, or idle notice is empty |
| X13 | detached Codex OSC 10/11 synthetic replies are gated by the provider adapter's `terminal.respondToColorQuery`; `start.ts` launches the responder right after `tmux new-session` when the adapter declares it (Codex does), with no fixed launch delay | provider-registry slice 2026-06-05 | gating in `src/commands/agent/start.ts`, responder in `src/lib/core/agent/tmux.ts#startOscColorQueryResponder`, flag in `src/lib/core/agent/providers/codex.ts` | lifecycle-guards test asserts Codex start launches the responder before publishing pid | input box may lose background tint if the responder attaches after Codex's first query |
| X14 | `codex resume <uuid>` restores session | Codex docs | `src/commands/agent/start.ts` | agent-sync: resume contains token | resume fails |
| X15 | Codex tool subprocesses expose `CODEX_THREAD_ID`, matching YACO state `sessionId` | live QA 2026-06-05 (`qa-codex-whoami`) | `src/lib/core/agent/whoami.ts` | whoami.test.ts: session-id fallback; live QA: `env -u TMUX_PANE yaco agent whoami --json` | `whoami` still resolves via `TMUX_PANE`; session-id fallback fails outside tmux pane env |
| X16 | `--no-daemon` (0.180.0) gives a session its own process; without it, the TUI's threads and hooks run in one shared `codex app-server`, with the environment of the session that started it | live QA 2026-12-23 | `src/lib/core/agent/providers/codex.ts`, `src/lib/core/agent/whoami.ts` (`CODEX_APP_SERVER`) | providers.test.ts: `--no-daemon`; whoami.test.ts: app-server ancestry | older Codex rejects the flag at start; a renamed server process puts daemon events on the starter's session again |
| X17 | Codex shows its composer before startup ends and holds an Enter until then | live QA 2026-12-23 | `src/commands/agent/start.ts#waitForInputTaken` | lifecycle-guards.test.ts: codex start | the first `send` joins the held `/rename` |
| X18 | In the default setup and in Plan mode the model asks with `request_user_input_async`: a `PreToolUse` with `questions[].title`, no dialog, and the composer stays open. So the session is `processing` or `idle`, not `blocked(question)` | live QA 2026-12-23 (gpt-6.3-astra, gpt-6-astra) | `src/lib/core/agent/hook-event.ts`, `prompts.ts#ASYNC_QUESTION_TOOL` | hook-event.test.ts: a question that does not stop the agent | a blocking question tool with a new name shows as `processing` |
| X19 | A turn in Plan mode logs its plan as `item_completed` / `Plan` with the `turn_id` before the `Stop` hook runs, and then the TUI opens "Implement this plan?", where `1` implements | live QA 2026-12-25 (0.180.0) | `src/lib/core/agent/providers/{output,plan-menu}.ts` | answer-plan-menu.test.ts, plan-menu.test.ts | the session is `idle` with the menu open, and Chat refuses messages |
| X19 | Threads of one process have different `session_id`s. `transcript_path` is `null` for one without a log (memory job, title). Each other thread has its log before its first hook, and the log of a side chat has `"attached_thread":true` in its first 4 KB | payloads recorded with 0.180.0, 2026-12-24 | `src/lib/core/agent/hook-event.ts#opensThread` | hook-event-identity.test.ts: threads of one Codex process | another thread takes the session over until the next prompt, or a `/new` is not followed |
| X20 | Codex adds `{id, thread_name, updated_at}` to `~/.codex/session_index.jsonl` when it runs a `/rename`, also with no turn yet, and not while it holds the Enter | live QA 2026-12-24, 0.180.0 | `src/lib/core/agent/providers/codex-names.ts` | lifecycle-guards.test.ts: codex start | `start` waits for a quiet screen again, about 1 s more |

## Missing Guard Tests

| Assumption | Risk | Suggested Test |
|-----------|------|----------------|
| C11: env -u CLAUDECODE | low | verify CLAUDECODE unset inside tmux session |
| X9: suppress_unstable_features_warning | low | verify no warning text on startup |
| X12: rollout file path/format | medium | verify rollout scan in no-DB scenario |
| X13: OSC color query responder | medium | live startup probe verifies composer background ANSI appears and literal `rgb:...` replies are absent |

## Verified Behaviors

Prior art confirmed through probes and testing — not assumptions.

| Behavior | Verification | Discovered |
|----------|-------------|------------|
| Claude SessionStart does not fire without prompt (delayed to first prompt) | R1 tested: monitored state file 20s, stayed `starting` | R1 |
| Codex Stop hook reliable in single test (P5: Stop fired promptly after completion, status→idle) | P5 probe 2026-04-10 | P5 |
| Claude `--resume <uuid> --name <handle>` natively supported, name synced to session file | P1 probe 2026-04-10 | P1 |
| Claude `--resume <name>` (by session name) natively supported | P2 probe 2026-04-10 | P2 |
| Codex `resume <name>` (by thread name) natively supported | P3 probe 2026-04-10 | P3 |
| Codex SessionStart does not fire without prompt (delayed to first prompt) | P4 probe 2026-04-10 | P4 |
| Codex rejects `--name` flag (exits with error) | tested | early dev |
| Codex accepts `/rename <name>` TUI command | tested + integration test verifies "Thread renamed" | R1 |
| Codex `/rename` works during processing | P6 probe 2026-04-10 | P6 |
| Claude SessionEnd fires on context reset (process still alive) | observed + code guard (hook writes idle, not delete) | early dev |
| Codex has no SessionEnd hook | Codex docs + tested | early dev |
| wrapper EXIT trap compensates both: deletes state file on process death | design + test coverage | early dev |

-> See: [lifecycle.md](lifecycle.md) for visual state diagrams and sequence flows
