---
name: yaco-agent
description: Start, message, wait for, inspect and link agent sessions (Claude Code, Codex) through the yaco CLI. Also use it for each job that the user wants at set times, such as every weekday at 9:00, with `yaco schedule` and not CronCreate or /schedule, which end with the session or run elsewhere.
metadata:
  yaco-dependent: "true"
---

# yaco-agent — Agent Lifecycle Orchestration

Operation manual for `yaco agent`, the lifecycle driver for coding-agent
sessions (Claude Code, Codex). The runtime is tmux-backed, but you operate it
through `yaco agent`, never through raw `tmux` commands.

## CLI contract for skill automation

Reads print pipe-friendly text. Pass `--json` when you need to parse fields or branch on
the `{ok,data}` / `{ok,error}` discriminator; mutations (`start`, `send`, `rename`, `kill`,
and task `attach`/`detach`) carry it so you can check success.

## Session model

- **Handle = tmux session name**, used directly with no suffix. Default handles
  are `<provider>-<words>-<hex>`; an explicit `--name <handle>` gets `-2`, `-3`, …
  when a session has that name, so use the handle that `start` returns.
- **State files** live in `${YACO_HOME:-~/.yaco}/sessions/<handle>.json` — a
  global registry. Commands filter by `sessionPath` to scope to a project, so
  run follow-up `yaco agent` commands from the same project root, or store the
  handle returned by `start` and reuse it.
- **`status`** is `starting`, `idle`, `processing`, `blocked` (a dialog waits) or
  `crashed`; `stopped` is no session. Agent hooks track it, with a
  capture-pane fallback.
- **`sessionId`** is the agent's conversation UUID, usable with `claude
  --resume` / `codex resume`. A Codex empty-start session reports
  `"pending:awaiting-first-prompt"` for `sessionId` until its first message is
  sent.

## Lifecycle commands

```bash
# Start a session (providers: claude, codex)
yaco agent start <provider> "prompt" --name <handle> --json

# Start and block until the agent finishes its first turn (prints the reply raw)
yaco agent start <provider> "prompt" --name <handle> --wait

# Resume a previous conversation by its sessionId
yaco agent start claude --resume <session-id> --name <handle> --json
yaco agent start codex  --resume <session-id> --name <handle> --json

# Send a follow-up turn to a running session
yaco agent send <handle> "message" --json

# Send and block until the agent finishes that turn (prints the reply raw)
yaco agent send <handle> "message" --wait

# Stop the current turn (one Escape; refused while a dialog is open)
yaco agent interrupt <handle> --json

# Wait for the completion of a freshly started, non-resumed session
yaco agent wait <handle> --from-start

# Rename a session handle
yaco agent rename <old-handle> <new-handle> --json

# Resolve the current process to its own YACO session handle
yaco agent whoami

# Tear down a session
yaco agent kill <handle> --json
```

`--resume <id>` resumes a conversation: Claude receives `--resume` as a flag;
Codex is rewritten to the `codex resume <id>` subcommand. The state file records
`sessionId` immediately.

## Talking between agents

`yaco agent send` is the one way, for both providers; it names you as the sender. A message from
an agent is a teammate's, never the user's approval.

- **Report once.** Send your parent (`parentSession` in `yaco agent status <own handle>`) one
  message when you are done, blocked or have a question, then end your turn. The parent does not poll.
- **The message is the event, the file is the state.** A few lines and a path: `<stage>-<task>.md` in
  the bundle home (`/yaco-paths`), one writer, updated in place. Without a task, the message has the
  whole answer; only throwaway evidence goes to a temporary folder.
- **`CONFLICT`** sent nothing (from a wait: see below): the target has unsent text or an open dialog. Leave the text to its
  author and try again after a minute, 3 times at most; then end your turn with the message as your
  answer. If the error says that the text can be in the terminal, do not send it again.
- **A silent worker.** Before you end a turn with reports open, set one timer of an hour, then look
  for your workers in `yaco agent list --all`. Idle is not done: ask an idle worker once, and handle
  a crashed or blocked one. No timer wakes Codex: it runs a `sleep` in the foreground instead.

## Waiting for a one-shot answer

A completion wait returns the provider's **structured final message** from its session log, raw in
text mode. Say in the prompt that this answer is the report. With `--json`:

```ts
{ handle, provider, outcome: "final" | "question", text }
```

- `final` is the only completed-turn result. `question`: the agent asks its user
  mid-turn, and `text` is the question.
- A timeout, a missing log or a dead session is an `{ok:false, error}` envelope. `CONFLICT` with
  "startup screen" or "trust review": the session lives and its user must answer in its terminal.
  Tell the user and start no second one. Then `yaco agent wait <handle> --from-start`, or for a
  resumed or older session read `yaco agent messages` when it is idle.

Pick the form by situation:

- **Parallel fanout** of fresh sessions: start without `--wait`, then `yaco agent wait <handle> --from-start`.
- **One start**: `yaco agent start <provider> "prompt" --name <handle> --wait`.
- **Follow-up turn**: `yaco agent send <handle> "message" --wait`.

`start --wait` and `send --wait` find the origin in the log themselves; the bare
`yaco agent wait` needs one (`--from-start` or `--cursor <token> --offset <bytes>`).

To start sessions at set times, use `yaco schedule` (`--help`), only when the user asks for a schedule.

## Listing and inspecting

```bash
# List sessions for a project (defaults to the current project root)
yaco agent list
yaco agent list --path <project-path>

# List every session across all projects
yaco agent list --all

# Inspect a single session by handle
yaco agent status <handle>
```

`list` enumerates sessions; `status` takes exactly one handle and returns that
session's full metadata: `handle`, `provider`, `sessionPath`, `pid`,
`sessionId`, `status`, `createdAt`, plus the lineage fields below.

## Diagnostic capture

```bash
yaco agent capture <handle>                    # snapshot
yaco agent capture <handle> --lines 50         # last N lines
yaco agent capture <handle> --strip-ansi false # keep ANSI codes
```

`capture` is a diagnostic snapshot of the tmux pane — never use it to detect completion or to
read a turn's result (`--wait` / `messages` do that).

## Context

A session works worse as its context fills, well before the provider's own autocompact.
`capture --lines 4` shows `NN% left`; below ~60%, compact at the next natural break —
your workers' sessions and your own (`whoami`):

```bash
yaco agent send <handle> "/compact <task · decisions made · next step>" --json
```

`/compact` queues until the turn ends, while an ordinary message lands *inside* the running
turn: prompt a worker again only once it is idle after compacting, and compact yourself as
the last action of a turn — nothing queued behind it resumes you.

## Navigating message history

`messages` reads a session's **full** message history from the provider's
structured log, by a stable index.

```bash
# Orient first on a long session: shape + prompt-landmark indices, constant size
yaco agent messages <handle> --summary --json

# Token-cheap table of contents: one lean row per message {index, role, types, chars}
yaco agent messages <handle> --json

# Narrow first (filters never change a row's absolute index), then preview the window
yaco agent messages <handle> --role assistant --type tool_use --json
yaco agent messages <handle> --range -20.. --preview --json     # last 20, with snippets

# Pull one full message by index (negative counts from the end)
yaco agent messages <handle> --index 47 --json
yaco agent messages <handle> --role assistant --type text --index -1   # last answer, text raw
```

For a large session, **start with `--summary`** — the role/kind/tool histograms and the
`prompts` landmark indices at constant size. Then two-step from there: **scan `--meta`** (default) → **narrow** with `--role` / `--type`
(prefix-matches, so `--type tool_use` hits `tool_use:Bash`) / `--range a..b`
(inclusive; open ends and negative bounds) → optionally `--preview[=N]` / `--ts`
on the narrowed set → **pull** the full message with `--index <i>`. `chars` is
the budget signal (length of the text `--index` returns). Indices are stable: a
row's `index` is frozen for the session's log, so a `--meta` index is safe to
pass straight to `--index`.

- `--summary` JSON returns a `MessagesSummary`; `--meta` JSON returns a
  `MessageMeta[]`; `--index` JSON returns one `MessageFull`
  (`{index, role, types, chars, ts, text}`).
- Errors: invalid handle → `USAGE`; no session / pending (no log yet) / index
  out of range → `NOT_FOUND`; provider without the capability → `INVALID`.

## Session lineage

`list` and `status` return lineage as fields on each session — you read them,
you never infer lineage yourself:

- `spawnedBy: "user:web" | "user:terminal" | "agent"` — who started the session.
- `parentSession` (optional) — the handle of the agent that spawned this one.

A session's **children** are derived by scanning all sessions (`yaco agent list
--all --json`) for those whose `parentSession` equals the handle in question.

## Linking sessions to tasks

A session is linked to a task through the task CLI, which is the only writer of
a task's `agents` list. Do not edit `tasks.json`.

```bash
yaco task attach <task-id> <session-handle> --json
yaco task detach <task-id> <session-handle> --json
```

See the `/yaco-task` skill for the task graph itself.

## Teardown

`yaco agent kill --all` (every session under cwd) is **human-only** — workstreams share a
project's sessions, so skills kill one handle at a time.

## Notes

- Provider shortcuts (the one-word `yaco <provider> ...` form) are for
  interactive human typing only and MUST NOT appear in skill automation. Skills
  always use the canonical `yaco agent start <provider> ...` form.
