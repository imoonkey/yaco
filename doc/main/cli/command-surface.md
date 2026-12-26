# Command Surface Matrix

> Last updated: 2026-12-24 (`agent history --grep`)

The canonical map of the `yaco` command surface. The CLI is consumed by AI
agents as much as by humans, so the surface is organized into CRUD-shaped
archetypes that line up across areas: every per-item read lands in **get /
inspect one**, every collection read in **list**, every cwd/identity read in
**resolve current**.

Legend: ✅ existing · 🆕 added in the read-surface pass · ✏️ improved in the
read-surface pass (text/contract) · 📜 added in the agent-messages pass · 📊 added in the usage-monitor pass.

| area | get / inspect one | list | resolve current | create / start | update / send | delete / teardown |
|---|---|---|---|---|---|---|
| agent | `status` ✏️ · `wait` ✏️ · `capture` ✅ · `output-cursor` · `output-follow` ✅ · `messages` 📜 | `list` ✅ · `history` ✅ · `summaries` ✅ · `providers` ✅ | `whoami` ✅ | `start` ✅ | `send` ✅ · `answer` · `ask-parent` · `interrupt` · `rename` ✅ | `kill` ✅ |
| task | `get` 🆕 | `list` ✅ (+`--state` 🆕) | — | `set` ✅ (upsert) | `set` ✅ · `attach` ✅ · `detach` ✅ | `rm` ✅ · `archive` ✅ |
| worktree | — (use `git`) | — (`git worktree list`) | — | `create` ✅ | `merge` ✅ | `cleanup` ✅ |
| schedule | — | `list` | — | `add` · `run` | `set` | `rm` |
| project | — | `list` ✅ | `current` 🆕 | `add` ✅ | `move` ✅ · `reorder` | `remove` ✅ |

Outside the grid — the agent commands that are not CRUD-shaped:

- **agent**: `usage [provider]` 📊 — subscription quota per provider (Codex via the local `codex app-server` JSON-RPC, Claude via its OAuth usage endpoint). Not CRUD-shaped: it reads an external account, not a YACO object. `--account <name>` reads a saved login (see `account`).
- **agent**: `account list [provider] | save <provider> | use <provider> <name>` — saved subscription logins per provider (claude, codex) in `${YACO_HOME}/accounts/<provider>/<name>.json`. A profile is the provider's own credential material, copied as-is. The name is the login's email (the account id when there is no email), with `~<id prefix>` added when a different account already holds that name. `save` saves the live login to its own profile. `agent usage` without `--account` does the same when the login has changed, except in the first 30 seconds after the change, when a sign-in can still be in progress. `use` does the same first, then makes `<name>` live; it also takes a unique prefix of a name. The switch is always manual.
- **agent**: `restore [<name>...] [--dry-run]` — resume the sessions that a crash of tmux or of the machine ended. `--auto` is for the app server. See [lifecycle.md](lifecycle.md#lost-sessions).
- **agent**: `mark-crashed` — internal, called by the wrapper EXIT trap (not a user command): generation/sentinel-guarded rewrite of a session state file to `crashed` + `exitCode`. See [state-contract.md](state-contract.md#crash-contract-fail-closed-crashed-tombstone).

- **agent history**: live and ended sessions of a project, or with `--all` of each registered one (`project` in the row). `--since` takes a UTC date, a time with its zone, or an age (`7d`, `12h`). `--grep <text>` keeps the sessions with that text in a message, in any case and with any white space, and adds `match` (`{messages, index, role, types, text}`: how many messages, then the last one of a person or the agent, else of a tool). It looks in each log of a session, the newest first; `match.log` is there when the match is in an earlier log, which `agent messages` does not read. `unread` counts the sessions with a log that could not be read. `--limit` then counts the sessions found. The session that asks is left out. It reads each log in the window, about 1 GB in a second or two, so give `--since` with `--all`. Text mode shows UTC times and says when older sessions are left out. `agent messages <id>` reads one. The app calls the shared read without these additions.
- **agent flags**: a subcommand refuses a flag that it does not have with `USAGE`. `agent start` and the text of `agent send`, after the name, pass it on.

A worktree is a git object, so YACO adds **no** worktree read command: `git
worktree list` and `git -C .yaco/worktrees/<slug> status` are its canonical readers.
The only YACO-specific bit (the slug↔path↔branch convention) is shared as a
core export instead — see [worktree.md](worktree.md#convention-export). There is
no `project get`: a project record is only `{name, path}`, so a keyed lookup
returns nothing `list` doesn't already show; `project current` (cwd→owner) is
the read with real value.

## Output convention — `{text}` is the default result envelope

Text mode (no `--json`) is the readable default for every ordinary
result-bearing command; `--json` is reserved for programmatic consumption and
the `{ok}` success/failure discriminator. Two text-mode envelopes exist, both
written verbatim by `render()` in `main.ts`:

- **`{help}`** — usage text only. `--help` as a flag of a command gives it, and the command does nothing. In `project` and `schedule`, a flag error before it and text after `--` have priority; in `agent`, it has priority at any place. For a subcommand of `agent` it is the usage of that subcommand only. `agent send` takes it only as its first argument, and else sends it. `agent start` and the provider shortcuts take it at any place before `--`; `yaco claude -- --help` goes to the provider. `agent history` and `output-follow` take it only alone.
- **`{text}`** — the single result-rendering envelope for ordinary commands.

`yaco --version` prints the version of the package; with `--json` it is `{version}`.

A handler branches exactly once, through the `dual` helper
(`cli/src/lib/core/render.ts`):

```ts
export const dual = (json: boolean, data: unknown, render: () => string): Result<unknown> =>
  ok(json ? data : { text: render() });
```

`render()` is only invoked in text mode, so the JSON path pays no formatting
cost. `--json` returns the structured record; text returns the rendered block.

**Streaming / process-owning commands are explicit exceptions** and never go
through `dual` or the `{text}` rule — they own stdout directly and exit before
the dispatcher renders an envelope: `agent output-follow` (NDJSON stream),
`align wait` (status words + own exit codes), `doctor` and `gate` (own
`renderText` + `process.exit`; the `--json` `{ok,data}` line carries a status
whose exit code is the pass/fail signal, so a red/failing result is not mapped
to the error envelope).

**Guarded fallback.** `render()` treats any ordinary
ok-result that reaches text mode without a `{text}`/`{help}` envelope as an
`INTERNAL` error (`renderExitCode` sets the exit code). A result-bearing handler
that forgets to branch through `dual` fails loudly instead of silently dumping a
compact JSON blob.

**Closed pipe.** `main()` handles `EPIPE` for all commands. A closed stdout ends the
command without output; a closed stderr loses the messages and nothing else.

## Area inventory (today)

Thirteen top-level areas: `agent` · `task` · `worktree` · `schedule` · `project` · `align` ·
`init` · `install` · `uninstall` · `doctor` · `paths` · `plan` · `gate`. `gate` (the thin verb
over `scripts/gate.sh`; see [gate.md](gate.md)) is a status command outside the
CRUD grid, shaped like `doctor` — it owns stdout and its exit code is the
pass/fail signal.

-> See: [README.md](README.md) for the per-area doc map.
