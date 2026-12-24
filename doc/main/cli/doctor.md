# Doctor Subcommand

> Last updated: 2026-08-13 (tmux, git and providers are executed, not merely
> located, and report the version they printed; `agent start` refuses a missing
> provider through the same `which` this check uses; providers skips when no
> agent CLI is installed; registry skips; skills-link resolves from the package;
> 2026-09-17: task-graph reads the fixed `.yaco/plan/tasks`)

`yaco doctor` runs the eleven required health checks against the current
yaco install + repo. Each check returns
`{name, status: 'pass'|'fail'|'skip', detail}`; the summary is `{pass, fail}`
only — a `skip` lands in neither bucket, so it never trips the exit code.
`skip` means "nothing to check here": a legitimate zero state, not a
degraded one.

The pure runner lives in `cli/src/commands/doctor.ts#runAllChecks(repoRoot?)`;
the CLI handler (`handleDoctor`) wraps it with argv parsing and emits
directly to stdout / exits directly (bypassing the dispatcher render path)
because of the always-Ok envelope contract.

## CLI surface

```
yaco doctor [--repo <path>] [--json]
```

| Flag | Effect |
|------|--------|
| `--repo <path>` | Scope the `task-graph` check to a specific repo (precedence: flag → `$YACO_REPO_ROOT` → `process.cwd()`) |
| `--json` | Emit `{ok:true, data:{checks, summary}}` envelope on stdout (always Ok — see below) |

## Required checks (stable contract)

| # | Name | What it asserts | Detail on pass | Detail on fail |
|---|------|-----------------|----------------|----------------|
| 1 | `binary` | `which yaco` resolves AND the binary is executable | resolved path, and `another yaco than this one` when it is not this package | `yaco not on $PATH — add <dir> to it` / `not executable` |
| 2 | `version` | Reports the version from `<package-root>/package.json`. **Never fails** — any read/parse error falls back to `0.0.0` and still passes. Every artifact now reports the real value: the manifest is a package asset, so the bundle and an installed tarball resolve it exactly as a source run does. `0.0.0` in the field means a damaged install, not a compiled one | `0.1.0` | — |
| 3 | `yaco-home` | `getYacoHome()` exists and is a directory | path | `missing — run yaco install` / `not a directory` |
| 4 | `registry` | `${YACO_HOME}/projects.json` parses — **skips** when the file is absent | `<file> (<N> project(s))` | the parse error |
| 5 | `skills-link` | `~/.claude/skills` is a real directory in which every skill **this package ships** resolves (manifest = `package-root.ts#PACKAGED_SKILLS_DIR`) | `<dir> (<N> skills from <manifest>[; <N> user override(s)])` | `legacy` whole-dir symlink / `missing` / `<N> skill link(s) missing` / an unreadable packaged manifest |
| 6 | `agent-hook-config` | At least one registered provider with a hooks adapter has its yaco-owned hook entry (`agent hook-event`) installed, and no provider config is broken: unreadable as a hook config, or with a hook that runs a `yaco` which does not exist (`provider.hooks.state()`) | which providers are wired | the broken config and what to do / `no yaco hooks in the provider configs` |
| 7 | `agent-wrapper` | `${YACO_HOME}/agent-wrapper.sh` exists and is executable | path | `missing` / `not executable` |
| 8 | `tmux` | `tmux` is on `$PATH` **and runs** — located with `which`, then executed with `-V` | `<path> (<what it printed>)` | `tmux not on $PATH — agent sessions will not start` / `<path>: cannot execute — <what running it produced>` / `<path>: \`tmux -V\` did not answer within 3000ms` |
| 9 | `git` | `git` is on `$PATH` **and runs** (`git --version`) | `<path> (<what it printed>)` | `git not on $PATH` / the same two exec failures as `tmux` |
| 10 | `providers` | At least one registered provider's `executable` is on `$PATH` **and runs** (`<exe> --version` over the provider registry) — **skips** when none is usable | which providers resolve, with the version each printed | — (never fails; see below) |
| 11 | `task-graph` | `yaco task validate` would succeed on the repo's resolved task store (in-process via `loadTaskStore + validateGraph`) — **skips** when that store is absent | `<tasksPath> ok` | `<N> integrity problem(s)` / `dangling symlink` / the errno that blocked the read |

`skills-link` mirrors the installer's additive-merge tolerance: a user override
of any shape at a shipped name passes; only a missing/dangling entry, a legacy
whole-dir symlink container, or an unresolvable manifest fails. It **counts** the
overrides in its detail, because a report that says "22 skills" while some of
them are somebody else's copy is not saying what the reader hears. Failing on
one is not an option: install deliberately keeps a user override, and install
throws on any failing check, so the check would break an install of a state
install itself chose to allow. `yaco install` plants skill links and nothing
else, so there is no global-instruction-file link to assert.

It is **package-scoped**, so it never skips — a package that cannot show its own
skills is broken, and "nothing to check here" would hide the one failure a
partial install produces.

The failure names three missing links and counts the rest, and *which* three is
a choice, not an accident of the directory read: the manifest listing is
`package-root.ts#listSkillNames` — the same ascending enumeration `yaco install`
plants links from — so the three are the alphabetically first.
-> See: [architecture.md#read-ordering](architecture.md#read-ordering).

`registry` is the mirror image. It stopped asserting a `yaco` entry because
nothing reads one: `skills-link` was the last consumer and now resolves the
manifest from the package. What is left is "the file parses", and an absent file
is the legitimate zero state of an `npm i -g yaco-cli` user who has not run
`yaco project add` yet. -> See:
[install.md](install.md#what-a-checkout-is-still-for)

`gh` is intentionally NOT a required check. The doctor surface is exactly the
eleven names above so consumers can rely on the contract. `claude-md-link` was
removed (install never claims `~/.claude/CLAUDE.md`); the removal was a
deliberate change to the published contract.

## `task-graph` skip — the unplanned repo

The check reads the task store at the fixed `<repo>/.yaco/plan/tasks`
(`TASKS_DIR`); the detail always names that path. A repo that has no store there has not been planned
yet; that is the zero state of every fresh clone, not breakage:

```
SKIP  task-graph  <repo>/.yaco/plan/tasks absent — no task graph yet (`yaco task set` creates one)
```

Because skips count in neither summary bucket, `summary.fail` stays 0, the
exit code stays 0, and `yaco install` — which bails when `summary.fail > 0` —
completes on a fresh clone.

**Absent is a zero state; unreadable is breakage.** The skip is only for a path
that is genuinely not there (`ENOENT`). A store that *is* there but cannot be
read fails, and says why:

| Store state | Status |
|---|---|
| no component of the path exists | `skip` |
| the repo root itself does not exist (a wrong `--repo`) | `fail` — bad input, not a zero state |
| a live symlinked plan root that has no tasks tree yet | `skip` |
| symlink dangling at a moved/extracted store — **at any depth**, `.yaco/plan` or `.yaco/plan/tasks` | `fail` — `dangling symlink[ at <component>]` |
| walled off by permissions | `fail` — the errno (`EACCES: …`) |
| loads but does not validate | `fail` — `<N> integrity problem(s)` |
| loads and validates (an empty store counts) | `pass` |

The dangling-symlink case is not hypothetical: pointing the plan root at a task
store kept outside the public tree is exactly how a repo separates its plan, and
laundering that broken link into a skip would hide it. The probe therefore climbs
to the nearest component that exists on disk rather than testing the leaf alone —
`.yaco/plan -> /moved/private-plan` breaks `.yaco/plan/tasks` just as
`.yaco/plan/tasks -> /moved` does, and the extracted *root* is the likelier shape.

## The execution probe — `which` is not enough

`tmux`, `git` and `providers` locate their executable with `which` and then
**run** it. A file that exists with the executable bit set can still be unable to
load: `/usr/local/bin/tmux` as a 2015 Homebrew symlink into a Cellar whose
libevent dylib is gone execs straight into `dyld: Library not loaded`. Reported
as `PASS tmux — /usr/local/bin/tmux`, the first thing that fails is `yaco agent
start`, with a raw dyld error naming neither tmux nor yaco — and only in the
contexts where that `$PATH` entry wins (ssh, launchd, cron), not in the login
shell where the check was run.

| Flag | Why that one |
|------|--------------|
| `tmux -V` | tmux's only version flag, and the only tmux call that neither contacts nor starts a server |
| `git --version` | touches no repo |
| `<provider> --version` | touches no session |

Each is the cheapest call that still loads the binary and every shared library it
needs, which is the whole point.

Three outcomes, kept distinct:

| Outcome | tmux / git | providers |
|---|---|---|
| exits 0 | `pass`, detail carries **what it printed** — the first non-empty line of stdout, or of stderr when stdout was empty; `no version output` only when both were, never a version | counts as usable |
| non-zero exit, or killed by a signal | `fail` — `cannot execute — exit 127: <what it said>` / `killed by SIGABRT: …`, where *what it said* is the first non-empty line of **stderr**, falling back to stdout | not usable; `installed but cannot execute: …` |
| no answer within **3000 ms** | `fail` — `\`tmux -V\` did not answer within 3000ms` | not usable; `installed but did not answer \`--version\` within 3000ms` |

The bound is the same one `which.ts` spawns under, and a timeout is its own
outcome: a machine too loaded to answer and a binary that cannot load call for
different remedies, and a hung binary must not hang the doctor run.

**A probe leaves nothing behind.** Each one runs in its own process group and the
group is killed after the spawn returns — on *every* outcome, not just the
timeout, because `spawnSync`'s own kill reaches only the process it started and
nothing at all kills a binary that crashed by itself. A `--version` call that
forked before it hung or died would otherwise outlive the check. The group is
only ever killed for a real child pid: `spawnSync` reports pid **0** when it could
not create one — an executable whose shebang names a missing interpreter, which
is the same class of breakage this probe exists to catch — and `kill(-0)` signals
the *caller's* group, so ungating that would have yaco SIGKILL itself.

`binary` and `agent-wrapper` are not probed this way, and stay a `which` plus an
executable-bit test: probing `binary` would mean spawning a second `yaco` — this
same command — from inside a doctor run, and `agent-wrapper` is a `bash` script
that the wrapper protocol never invokes with a version flag.

Reporting the version is worth having on its own — skew between two installed
tmux binaries has already produced a fabricated test result on this project (a
version-skewed client returned empty output that a probe read as a real answer),
which is also why exit-0-with-no-output is reported as silence rather than
rendered as a version.

The probe lives in `doctor.ts` and **not** in `which.ts` deliberately. That module
is the single `$PATH` lookup shared with `agent status` (a status-bar render) and
`agent start` (a hot path); putting an exec inside it would make both execute
binaries on every call, and a provider is a Node program costing hundreds of
milliseconds against tmux's few. `which()` answers exactly one question; doctor is
the command whose job is to run the checks.

## `providers` skip — the machine with no agent CLI yet

YACO ships no agent. A machine with neither `claude` nor `codex` installed is a
legitimate starting point — the documented first commands are `npm i -g
yaco-cli` then `yaco install`, and nothing says an agent CLI has to come first:

```
SKIP  providers  no usable provider (claude not installed; codex not installed) — install one before starting agents
```

`yaco install` throws when any check fails, so a fail here would throw the
documented install of anyone who had not installed an agent yet — and there is
nothing install could do about it, because installing `claude` is not something
it owns. That is the line between this check and the package-scoped ones:
`skills-link` stays fail-closed because a missing packaged asset *is* this
package's doing. Same rule as [`registry`](#required-checks-stable-contract) and
`task-graph`, applied to a machine rather than a repo.

The condition stays visible rather than being dropped: the detail names every
provider that is missing and what to do about it, `SKIP` prints in text mode,
and `yaco install` prints its doctor lines including the skips. What is gone is
only the exception. `README.md` states the prerequisite up front.

And the skip is not the end of it: `yaco agent start` refuses the same missing
provider, with the same message, using the same lookup —
[`which.ts`](../../../cli/src/lib/core/which.ts) is one function, shared by this
check, the provider lines of `agent status`, and the start path. (The execution
probe on top of it is doctor's alone — see
[above](#the-execution-probe--which-is-not-enough) — so `start` still refuses only
what `which` cannot find, and a provider that resolves but dies is described by
the provider's own error, as every other bootstrap failure is.) Install
tolerating an absent provider while `doctor` keeps it visible would be hollow if
the first command after it still died anonymously. -> See:
[lifecycle.md](lifecycle.md#bootstrap-failure-what-start-can-name-and-what-only-the-provider-can)

**One provider is enough, and the partial case is a pass, not a skip.** With
`claude` present and `codex` absent the check passes and names the missing one in
its detail (`claude=/path/to/claude (1.2.3); codex not installed`).

**A provider that is installed but cannot run is unavailable, not failed.** It
does not count toward the usable set — it cannot start an agent — but the check
still skips rather than fails when nothing usable is left, for exactly the reason
above: install throws on any failing check, and a provider's state must never
block an install. What separates the two is the wording, which names the path and
what running it produced:

```
SKIP  providers  no usable provider (claude=/usr/local/bin/claude installed but cannot execute: exit 9: node: bad option; codex not installed) — install one before starting agents
```

The `providers` and `agent-hook-config` checks keep their fixed names but build
their detail by iterating the provider registry (`listProviders()` from
`lib/core/agent/providers`): `providers` probes each adapter's `executable`,
`agent-hook-config` probes each hook-bearing adapter's `state()`. No
per-provider check names are introduced — adding a provider widens the detail
string, not the check list.

## --json envelope contract (HIGH 3 from review pass 1)

doctor is a **STATUS command**: the `--json` envelope is ALWAYS
`{ok:true, data:{checks, summary}}` on stdout, even when checks fail. The
exit code (0 vs 1) carries the pass/fail signal.

| Outcome | Stdout | Stderr | Exit |
|---------|--------|--------|------|
| All pass | `{"ok":true,"data":{"checks":[...],"summary":{"pass":11,"fail":0}}}` | empty | `0` |
| Any skip | `{"ok":true,"data":{"checks":[...],"summary":{"pass":10,"fail":0}}}` | empty | `0` |
| Any fail | `{"ok":true,"data":{"checks":[...],"summary":{"pass":N,"fail":M}}}` | empty | `1` |

Why always-Ok: callers parse `data.checks` unconditionally without having to
disambiguate two envelope shapes. The exit code is the pass/fail signal.

To honor this contract the handler reaches `process.exit()` directly
(bypassing the dispatcher's render path, which would map any non-zero exit to
an error envelope). Same convention as `yaco align wait`.

## Text mode

Text mode prints `PASS` / `FAIL` / `SKIP` + a padded name + the detail, one
line per check, then a `<pass> pass, <fail> fail` footer. Exit code matches
`--json` mode (0 when summary.fail = 0, else 1).

## `--repo` wire-through (HIGH 2 from review pass 1)

`yaco install --repo X` resolves repoRoot to X and threads it through to
`runDoctor`, which calls `runAllChecks(X)`. `yaco doctor --repo X` does the
same directly. This guarantees the `task-graph` check is scoped to the repo
that install just mutated — not whatever `cwd` happens to be when the doctor
subprocess runs.

## `task-graph` in-process

The `task-graph` check used to spawn `yaco task validate --json` as a child
bun process; now it runs `validateGraph((await loadTaskStore(tasksPath)).tasks)`
directly (both are pure helpers in `lib/core/task`). Eliminates one bun startup
per doctor run and avoids the test-mode argv plumbing nightmare. The `await` is
why `runAllChecks` and `runInstall` are asynchronous: the store walk is
`fs/promises` for the sake of the app that also calls it.
-> See: [task.md](task.md#reading)

It is graph integrity only, so it is **not** equivalent to `yaco task validate`:
that command additionally fails on a cross-host stale lock
(`error.details.staleLocks` — see [task.md](task.md#locking)). A doctor-green
task store can still have a lock `yaco task validate` would reject.

## Tests

- `cli/test/unit/commands/doctor.test.ts` — `runAllChecks` direct calls and
  subprocess coverage. Asserts the 11-name stable order; the `{name, status,
  detail}` per-check shape; the `{pass, fail}`-only summary; the all-pass
  case after a fresh install; per-check failure modes (yaco-home missing,
  registry missing, skills link missing, agent-wrapper missing, no hook
  entries); the providers zero state (no agent CLI on a `$PATH` built from
  shims, so no inherited directory can supply one → `skip`, both names and the
  remedy in the detail, `summary.fail` 0; one provider present → `pass`, still
  naming the missing one); the execution probe against planted shims that die
  the way a broken binary does (a version-printing tmux → `pass` carrying that
  version; one killed by a signal and one exiting non-zero → `fail` / `installed
  but cannot execute`, quoting what it printed; one that never answers → the
  timeout wording, and the run still finishes; an absent tmux → the unchanged
  `$PATH` hint; an unusable provider → `skip` with `summary.fail` 0, so install
  still completes); every row of the store-state table above
  (absent → `skip` with the name list unchanged; malformed, invalid, dangling
  at the leaf, dangling at the plan root, permission-walled, missing `--repo`
  → `fail`; live symlinked plan root with no tasks tree → `skip`); the `--json`
  envelope contract on failure (`{ok:true, data:{...}}` stdout + exit 1 + empty
  stderr); and the `--repo` wire-through against a sandbox repo.
- `cli/test/unit/commands/install.test.ts` — the fresh-clone flow: `yaco
  install --repo <clone>` against a checkout with no `.yaco/plan/` exits 0 with a
  `task-graph` skip, in-process and as a subprocess.
- `cli/test/integration/install.test.ts` — the same flow through the real
  entry point: `git archive HEAD tools cli agent-config` into a sandbox (no
  `.yaco/plan/`), then that export's `tools/install.sh --cli-only` with the closing
  doctor **enabled**, asserting exit 0 and the skip line. The older bootstrap
  case runs `--skip-doctor` against this checkout, which has a `.yaco/plan/`, so it
  cannot cover this.
- `cli/test/integration/pack.test.ts` — the stranger's machine end to end: the
  real `npm pack` tarball, installed into a temp prefix, then `yaco install` on
  a `$PATH` carrying only the prefix, `node`, `which` and shims — asserting
  first that neither provider resolves under it, then exit 0, the `SKIP
  providers` line in install's own output, and `summary.fail` 0.
