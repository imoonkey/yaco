# Development Guide

> Last updated: 2026-09-17 (the fixed `.yaco/plan` layout; prior dual-artifact npm package + the skills mirror)

## Prerequisites

- Node 24.15+ (the CLI type-strips its own TypeScript; `node:sqlite` is a built-in)
- tmux installed and in PATH
- Claude Code and/or Codex CLI installed

## Running

```bash
# From the checkout — the same launcher the tarball installs, over `dist/`
npm run build            # once, and after any src/ edit
node bin/yaco.mjs <area> <command> [args]
node bin/yaco.mjs agent list --all --json

# If installed via the monorepo install script
yaco <area> <command> [args]
```

`src/main.ts` is not runnable on its own: it exports `main` and never calls it,
so importing the dispatcher — which the tests and the export audit do — can
never run a command. `bin/yaco.mjs` owns invocation.

Top-level provider shortcuts collapse to `yaco agent start <provider>`:

```bash
yaco claude "Fix the tests" --name fixer
yaco codex "Implement auth" --name builder --model o4-mini
yaco claude --json -- --output-format json    # everything after `--` → claude verbatim
```

### Hourly Claude Haiku keepalive

`tools/claude-usage-keepalive.sh` runs one bounded turn: it starts a uniquely
named Claude session through `yaco agent`, sends `hi` to the `haiku` model,
waits at most two minutes, and kills that exact handle on success, failure, or
interruption. The script is intentionally one-shot; cron owns the schedule.

Use an absolute checkout path in `crontab -e`, and make the installed `yaco`
binary visible to cron:

```cron
PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin
0 * * * * /absolute/path/to/yaco/tools/claude-usage-keepalive.sh
```

Run `bash tools/claude-usage-keepalive.test.sh` for the hermetic lifecycle test.
The root `scripts/verify.sh` runs it automatically.

## Building

`npm run build` produces **two** artifacts from one source tree, and the
duplication is deliberate:

| Script | Output | Why it exists |
|---|---|---|
| `build:assets` | `agent-config/global/` | the skills, mirrored in from the repo — see [The skills mirror](#the-skills-mirror) |
| `build:bundle` | `dist/yaco.mjs` (esbuild, ESM, `node24`) | the command artifact. A `tsc` module graph costs +65–85 ms per command — see [Startup budget](#startup-budget) |
| `build:lib` | `dist/**.js` + `dist/**.d.ts` (`tsconfig.build.json`) | the exports map. TypeScript source under `node_modules` fails plain Node with `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`, so an installed consumer can only import emitted JS |

`rootDir: src` → `outDir: dist` is load-bearing, not cosmetic: it puts
`src/package-root.ts` at `dist/package-root.js`, one level below the package
root in both layouts, which is what makes
`fileURLToPath(new URL("../", import.meta.url))` correct from source, from the
emit, and from esbuild's inlined copy. Rooting the emit anywhere else silently
retargets every packaged asset.

`prepack` runs `clean && build`, so `npm pack` cannot ship a stale `dist/`;
`clean` removes the mirror too, and `build` puts it back.

The suite spawns `bin/yaco.mjs` and resolves the skills manifest from the package
root, so a Vitest `globalSetup` (`test/build-bundle.setup.ts`) rebuilds the
bundle *and* the mirror before anything runs — including a focused
`npx vitest run <file>`, which is exactly where a `npm test`-only hook would have
left you testing yesterday's code. Another run in the same checkout can go on: the
bundle comes with a rename, and the mirror writes only the files that differ.

### The skills mirror

`scripts/sync-agent-config.mjs` copies the repo's `agent-config/global/` into
`cli/agent-config/global/`, which the `files` allowlist ships and `.gitignore`
keeps out of git. `yaco install` and `yaco doctor` read the manifest from there
through `package-root.ts#PACKAGED_SKILLS_DIR`, so an installed package carries
its own skills and never links into a checkout.

A checked-in `cli/agent-config -> ../agent-config` symlink would have avoided the
copy and was measured first: **`npm pack` drops a symlinked directory from the
tarball without a word**, which ships a package with no skills and no error. The
script also deletes what the source no longer has, so a skill deleted upstream
cannot survive in the package as a stale link target.

Two consequences for a skill author working from a clone:

- **editing a skill needs a rebuild**, because `~/.claude/skills/<name>` points at
  the package's copy, not at your working tree — `tools/install.sh --cli-only`, or
  `npm run build:assets` if you are only running tests;
- **adding or removing a skill needs a golden recapture**, because
  `install --dry-run` plans one action per shipped skill. -> See:
  [test/golden/README.md](../../../cli/test/golden/README.md).

Provider hooks and normal `yaco ...` commands use the installed binary
(`${YACO_BIN_DIR:-~/.local/bin}/yaco`), so a source build never updates live
Claude/Codex hook behavior.

### Startup budget

Alternating samples, 30 fresh processes per variant, this machine, Node 24.15.0
(2026-08-11). The Bun column is a real binary built from `375baaf4`, the commit
the design's measurements were taken at — not a recalled number.

| Command | Bun binary | esbuild bundle | `tsc` module graph |
|---|---:|---:|---:|
| `--help` | 62.9 ms | 69.6 ms (+6.7) | 128.1 ms (+65.2) |
| `task list --workset all --json` (469 tasks) | 84.6 ms | 108.3 ms (+23.7) | 169.7 ms (+85.1) |

Mutating hook path, isolated `YACO_HOME` and session store, p95:
`UserPromptSubmit` 86.1 ms → 110.6 ms (**+24.5 ms**, gate: < 50 ms);
`Stop` 211.0 ms → 232.3 ms (+21.3 ms, measured separately because of its
deliberate 120 ms debounce).

This is the whole case for shipping two artifacts: the bundle pays about
+7–24 ms against Bun, and the module graph pays +65–85 ms.

## Installing / Updating

```bash
tools/install.sh --cli-only
```

`tools/install.sh` is a thin bootstrap: it checks the Node floor, packs
`yaco-cli`, installs that tarball with
`npm install --global --prefix <dirname $BIN_DIR>`, and installs the CLI
workspace's dependencies first when the clone has none (see
[install.md](../../main/cli/install.md#bootstrap-dependencies)), then
`exec env YACO_REPO_ROOT=$REPO YACO_BIN_DIR=$BIN_DIR "$BIN_DIR/yaco" install
"$@"`. `$YACO_BIN_DIR` must end in `/bin`; npm --global installs into
`<prefix>/bin` and the script refuses to guess. The canonical installer is `yaco install`
itself (`cli/src/commands/install.ts`) — it merges yaco hooks into
`~/.claude/settings.json` + `~/.codex/hooks.json` (canonical command
`<BIN>/yaco agent hook-event <Event>`), writes `${YACO_HOME}/agent-wrapper.sh`,
links the global agent-config skills, runs one `npm install` at the
**workspace root** (the only place that links `packages/*`; skipped for
`--cli-only`, for a non-checkout, and in a linked worktree — see
[install.md](../../main/cli/install.md#the-app-install-runs-at-the-workspace-root)),
upserts this repo into `${YACO_HOME}/projects.json`, removes legacy
`$BIN_DIR/{mt,multmux}` symlinks, and runs `yaco doctor`.

Flags: `--cli-only`, `--skip-hooks`, `--no-registry`, `--skip-links`,
`--skip-doctor`, `--dry-run`, `--repo <path>`, `--bin-dir <path>`, `--force`,
`--json`.

`yaco doctor [--repo <path>] [--json]` runs eleven required checks; the
`--json` envelope is always `{ok:true, data:{checks, summary}}` with exit
0 / 1 carrying the pass/fail signal. A check may report `skip` (a zero
state, e.g. `task-graph` in a repo with no task store at
`.yaco/plan/tasks`); skips count in
neither summary bucket, so they keep the exit code at 0. A store that is
there but unreadable still fails.

### Installed-binary rule for agent runtime changes

If a change touches hook execution, provider adapters, tmux lifecycle, wrapper
behavior, or anything validated by real-agent tests, run:

```bash
tools/install.sh --cli-only
```

before starting a live Claude/Codex session or interpreting an integration-test
failure. Hooks in `~/.claude/settings.json` and `~/.codex/hooks.json` call the
installed `yaco agent hook-event ...`; a source run leaves those hooks on the old
binary. (`cli-sqlite-hop` broke that build — see "One runner, two projects".)

-> See: [install.md](../../main/cli/install.md), [doctor.md](../../main/cli/doctor.md)

The agent runtime skill source of truth is
`agent-config/global/skills/yaco-agent/SKILL.md`; the installer links each packaged
skill into the global skills location.

## Testing

```bash
npm run typecheck         # tsc --noEmit; Vitest strips types, it does not check them
npm run test              # unit tests, no tmux required
npm run test:pack         # pack + install the tarball into a clean prefix, use it
npm run test:integration  # reinstalls CLI, then tmux-backed integration tests
```

All four are steps in `scripts/verify.sh` except `test:integration`, which needs
tmux and a real provider.

### Re-running the read-path measurements

Every before/after figure in [read-path.md](../../main/cli/read-path.md) comes
from one of these, except the provider-catalog bound, whose one-off procedure is
below. The starvation harnesses queue a timer, keep re-queuing it for as long as
a route runs, and report the worst gap per invocation — so they measure what an
unrelated already-queued request waits, not the route's own wall time. `--home`
reads a real provider home; it is read-only, and needs `--project` plus a
`YACO_HOME` holding that home's session state files.

Both `history-stall.ts` lines take `--scale 10` for the ten-times tree, or
`--home ~ --project /abs/repo` instead of `--scale` to read a real provider home;
the three fixtures in `read-path.md`'s cutover 5 are exactly those three forms of
the first command.

`history-stall.ts` builds its fixture in a child process, so no spawn baseline
carries the heap of writing it. Its own routes still grow one, and the `retired`
control most of all — **and that bias runs one way**: a forked route inherits the
parent's native high-water mark while an in-process call pays no fork, so the
controls raise the `subprocess` side of the comparison and barely move the other.
On the 10x fixture, full run against narrowed on the same fixture and machine:
`subprocess` p95 91.7 → 29.8 ms, `spawn-noop` 100.9 → 33.2 ms, `in-process`
31.7 → 18.4 ms.

So **the gate is the narrowed command**, and a full run is the qualitative
control-separation table — it shows the retired reader failing the bound the
shipped one clears, which is a different question from whether the shipped one
clears it. The harness prints `NOT THE GATE` on any run that included a control,
so a figure quoted from the wrong one is visible in its own output.

```bash
node cli/test/bench/summary-stall.ts [--scale 1|10] [--home ~ --project /abs/repo]
node cli/test/bench/summary-stall.ts --sqlite-probe --home ~   # the admitted query's own cost
# the gate: the narrowed run every figure in read-path.md's cutover 5 comes from
node cli/test/bench/history-stall.ts --routes spawn-noop,subprocess,in-process --scale 1
# the control-separation table — qualitative; prints NOT THE GATE
node cli/test/bench/history-stall.ts --scale 1
node cli/test/bench/history-stall.ts --sqlite-probe --home ~   # the windowed query's own cost + plan
node cli/test/bench/transcript-bench.ts claude <log.jsonl>   # chat page on a real log (or: codex)
node cli/test/bench/message-read-bench.mjs        # needs `npm run build` — it spawns bin/yaco.mjs
```

The provider catalog has no committed harness, because what its cutover had to
prove was that the read does no I/O, which the export audit asserts statically.
Its bound was taken by hand, from `cli/`, and is a CLI-only lower bound on the
retired route — the app also paid a synchronous `ssh-add` probe per spawn:

```js
// median of 21 `execFile(process.execPath, ["bin/yaco.mjs","agent","providers","--json"])`
// after one warm-up, against 21 in-process providerCatalog() calls.
```

Two of the gates are committed tests rather than benches, and run in
`scripts/verify.sh`: `app/server/src/routes/__tests__/tasks-read-starvation.test.ts`
(the complete route comparison, which is why it lives in `app/server` — the old
route's environment builder is imported; the synchronous `ssh-add` probe, which
the builder now runs only on macOS, is part of the baseline on each platform) and
`cli/test/integration/task/read-starvation.integration.ts`. Both are skipped
with a stated reason when `cli/dist` is unbuilt.

`tasks-read-starvation.test.ts` seeds its fixtures from this repository's
own `.yaco/plan/tasks` when it is there, and from a generated tree of the same
scale when it is not — **which it is not on CI, since `.yaco/plan/` is a
separate repository.** A worktree made by `yaco worktree create` carries the
real store through its `.yaco/plan` link. Every test name says which
(`[repository data]` / `[synthetic data]`), because the two are not
interchangeable: the generated tree is uniform where the real graph is not, and
a limit that only the real graph reaches will pass on the stand-in. A worktree
missing the link gets it back from re-running `yaco worktree create <slug>`:

```bash
wt=$(git rev-parse --show-toplevel)
ls -ld "$wt/.yaco/plan"                  # expect a symlink to the primary's plan
(cd "$wt/cli" && npm run build:bundle)   # the fixture skips itself without cli/dist
(cd "$wt/app/server" && npx vitest run --project timing \
   src/routes/__tests__/tasks-read-starvation.test.ts --reporter=verbose)
```

The numbers are load-sensitive enough that a single run in either direction is
not evidence — record `ps -eo pcpu,pid,comm --sort=-pcpu | head` beside them.

### The environment of a unit test

`test/hermetic-env.setup.ts` runs before each unit test file of `cli` and
`app/server`. It removes the variables that the calling shell gives (`YACO_*`, the
provider homes, the tmux client, the Git variables of a hook), and gives tmux a
socket folder of its own. `HOME` stays: a test that writes to `~/.yaco`, `~/.claude`
or `~/.codex` sets its own `HOME` or `YACO_HOME`.

`test/real-home-guard.setup.ts` enforces that: a write to one of them through `node:fs`
throws, and the test fails also when its subject catches the error. It does not see
the writes of a child process or of SQLite.

### One runner, two projects

Everything runs under Vitest. `cli-sqlite-hop` moved the last six files —
database fixtures that opened `bun:sqlite` — onto `node:sqlite`, which deleted
the temporary `test/cohorts.mjs` dual runner along with its stub and guard.

`vitest.config.ts` declares the two suites as projects, and the split is one
directory: `integration` is `test/integration/**`, `unit` is everything else.
Both include `*.test.ts` **and** `*.integration.ts`, so a file cannot land in no
suite by being named the other way, and neither list is hand-maintained.

```bash
npx vitest run --project unit          # == npm run test:unit
npx vitest run --project integration
npx vitest run <files>                 # focused, any project
npx vitest run --sequence.shuffle --sequence.seed=<n>   # smoke out order coupling
```

`test/helpers/cli-process.ts` owns how a test starts the CLI: `runCli(args,
opts)` spawns `process.execPath` on `bin/yaco.mjs` — the launcher an
`npm install -g` puts on the user's PATH, guard and bundle included, so a
subprocess assertion is an assertion about the shipped thing. Never spell the
runtime at a call site: `runCli` uses `process.execPath` because the golden
sandbox hands its child an empty `PATH`.

**Bun no longer runs this CLI at all.** `src/lib/core/agent/session-id.ts` and
`providers/{history,project-move}.ts` import `node:sqlite`, which Bun 1.3
cannot resolve. The one place Bun still appears is the startup table above,
where a binary rebuilt from `375baaf4` supplies the parity baseline.

The `node:sqlite` mapping, for reading the three files: `Database` →
`DatabaseSync`, `{readonly}` → `{readOnly}`, `db.query(sql)` → `db.prepare(sql)`,
and raw SQL through `db.exec` — `DatabaseSync` has no `run`. One behavior
difference, not a rename: a `.get()` that matches nothing is `undefined`, where
`bun:sqlite` gave `null`.

Test split:
- `npm run test` / `npm run test:unit`: pure unit tests (model, state, providers, lifecycle, hook-event, hooks-install, agent-wrapper.sh content+exec, agent-dispatch parseStartArgs / send --stdin / capture envelope, dispatcher + envelope, task validation / graph / store / archive / lock, worktree slug validation), no tmux required.
- `npm run test:integration`: first runs `npm run reinstall`
  (`../tools/install.sh --cli-only`) so provider hooks execute the current
  binary, then runs tmux-backed integration tests (path-scoped, real-agent
  lifecycle/sync, lifecycle guards), task CLI integration
  (`task-cli.integration.ts`), and the worktree lifecycle suite
  (`worktree.integration.ts` — tmpdir git repo + fake `gh` on PATH, no network).
  Real-agent cases must not overlap in tmux, so the integration project is run
  as its own Vitest invocation rather than alongside the unit files, and with
  `fileParallelism: false`: `install.test.ts` runs `tools/install.sh`, whose
  `prepack` deletes and rebuilds `dist/` under every other file's feet.
- `npm run test:pack` (`test/integration/pack.test.ts`): the only test that
  leaves the checkout. It packs, installs into a clean prefix, and from a
  directory with no yaco above it runs the command, imports every exports-map
  entry under plain Node with **no conditions set**, resolves the wrapper and
  manifest from the package root, fires the hook command it installed, and
  asserts the install wrote nothing under `HOME` but npm's own cache. Nothing
  else in the suite can see a broken `files` allowlist.

Integration tests live in `test/integration/`. Agent lifecycle tests verify hook-driven status transitions, ready-state syncing, PID/sessionId resolution, real name sync, and real resume flows with Claude/Codex. Task tests assert the `--json` envelope, the `--repo` resolution to `<repo>/.yaco/plan/tasks`, the milestone state derivation (in-flight `running`, all-cancelled `cancelled`, a stale recorded value corrected on read, the old parent re-derived after a reparent, `set` refused on a milestone), --file ENOENT → USAGE, and the lock contracts (contention + local stale-PID reclaim + cross-host never-auto-broken). Worktree tests cover create at `.yaco/worktrees/<slug>` (self-excluded via `info/exclude`) + idempotence + provision hook + `--base`, local merge rebase + ff-only, real-conflict rebase abort, PR mode envelope (asserts gh stdout never leaks into caller stdout), cleanup safety + `--force`, cross-repo isolation, and strict per-subcommand flag rejection.

### Testing a window that `sleepSync` holds open

The Stop debounce (`hook-event.ts#runHookEventForSession`) blocks the thread for 120 ms and
then re-reads the state file, so a test that has to mutate that file *during* the window
cannot use a timer — the event loop is parked. It needs a second process, and that is where
the trap is: the process launch itself competes for the window. `test/hook-event.test.ts`
paid ~10 ms of `fork`/`exec` inside a 60 ms head-room and went red on CI roughly a third of
the time on a contended core.

`armRivalWrite()` is the shape to copy for any test like this:

1. spawn the writer and **wait for it to say `ready`** — the launch is paid for before the
   window opens;
2. `fire()` hands it the payload over stdin, then the window opens; the writer holds a fixed
   `STOP_DEBOUNCE_MS / 4` delay and writes **in-process** (node, `writeFileSync` +
   `renameSync`), so nothing forks inside the window — not even `mv`;
3. `confirmLandedInWindow()` asserts the write's own timestamp fell inside the window. Without
   it the test can pass for the wrong reason: a writer landing *after* a broken debounce
   committed `idle` looks identical to a back-off;
4. children are tracked and `settleRivals()` is awaited in `afterEach` before `rmSync` —
   a detached late writer used to leave `ENOTEMPTY` on the temp dir.

Raising the window or the offset instead only lowers the failure rate and leaves the race.

`YACO_TASK_LOCK_TIMEOUT_MS=<ms>` overrides the default 10s task-lock retry budget — handy when locally reproducing cross-host lock contention without a long wait. It is read at the command edge (`cli/src/commands/task/lock-timeout.ts`) and threaded down explicitly, so it applies to every command that takes the lock and to none of the library below it.

### Golden matrix

`test/golden/` freezes the CLI's observable surface — exit code, stdout, stderr,
and the durable `$YACO_HOME` state — for every case in `cases.ts`, run against a
hermetic sandbox (`fixture.ts`: its own `$HOME`, `$YACO_HOME`, and a `$PATH`
holding one empty directory, so `which tmux` and the provider probes fail
identically everywhere). Machine-specific paths are redacted, so a matrix diff
can only report behavior. It is the parity baseline for the Node port.

```bash
node test/golden/capture.ts --out test/golden/matrix.json
```

Two matrices are committed and they are verified differently:

| File | Status | Verified by |
| --- | --- | --- |
| `matrix.original.json` | Captured on Bun **before** [read ordering](../../main/cli/architecture.md#read-ordering) was defined. Records one machine's undefined `readdir` order, so it is not reproducible. | Never recaptured. |
| `matrix.json` | The live baseline, captured after. Machine- and runtime-independent. | `golden.test.ts` recaptures and compares byte for byte. |

`ordering-delta.test.ts` compares the two committed files: a case that reads no
order-bearing directory must be byte-identical, and only the order-sensitive ones
get the weaker order-free comparison. Both carry a `casesDigest`; changing
`cases.ts` changes it and requires recapturing `matrix.json`. `matrix.original.json`
cannot be recaptured from a checkout that already has the sort — a case-list change
ends that comparison rather than updating it, so add cases before you need them.

When a change is *meant* to alter output, recapture `matrix.json` in the same
commit and say in the message which cases moved and why.

### Mocking a module

Use `vi.mock`, which is file-scoped by construction — one process per file, no
registry to leak. State the factory closes over must be created with
`vi.hoisted`, because `vi.mock` is hoisted above every import.

```ts
const tmux = vi.hoisted(() => ({ alive: false }));

vi.mock("../src/lib/core/agent/tmux.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/core/agent/tmux.ts")>()),
  checkSessionAlive: () => tmux.alive,
}));
```

Spreading `importOriginal()` keeps every export the factory omits real. Drop it
and an unlisted export is `undefined` at the call site.

**The landmine.** `vi.mock` replaces a *module's exports*. A real function's own
internal calls to its module's other top-level bindings are untouched — so
mocking `sendKeys` does not change what the real `sendKeysWhenInputEmpty` calls.
Bun's `mock.module` did rewrite those, which is why a straight port of a
bun-era mock can silently stop exercising the path it used to. When a mocked
module's functions call each other, mock the *entry* the code under test
actually reaches (`test/lifecycle-guards.test.ts` has a worked example).

**Mocking a builtin is how an ordering test stops being about the machine.**
`test/unit/core/project/move.test.ts` and `test/unit/package-root.test.ts` mock
`node:fs` so `readdirSync` answers in *descending* name order. Staging a fixture
"deliberately out of order" cannot do that job: a directory read reflects
creation order only on filesystems that keep it, and the tmpfs under `/tmp`
answers in name order however the directory was built — so the assertions would
have held with every production `.sort()` deleted. Forcing the worst order at
the read makes them statements about the reader. The mock applies to the whole
file, which is deliberate: the rest of those files then also runs against the
worst order.

`test/unit/module-mock-scope.test.ts` fails the suite if any test file calls
`mock.module(`. The registry it guarded is gone with the runner; the guard stays
because the call is still writable, and it names the real problem where an
unresolvable `bun:test` import would not.

### Verifying provider adapter changes

Provider work lives in the typed registry under
`src/lib/core/agent/providers/` (see
[providers.md](../../main/cli/providers.md#provider-adapter-model)). Run the
slice that matches what you touched, then the full unit suite:

```bash
# Contract / start / status / rename / whoami / tmux / terminal runtime
npx vitest run test/providers.test.ts test/start.test.ts test/rename.test.ts \
  test/whoami.test.ts test/tmux.test.ts test/lifecycle-guards.test.ts

# Hooks, install, doctor (registry-driven)
npx vitest run test/hooks-install.test.ts test/unit/commands/doctor.test.ts \
  test/unit/commands/install.test.ts

# Providers JSON surfaces + the codex SQLite history/summary fixtures
npx vitest run test/agent-json-surfaces.test.ts test/history.test.ts test/summary.test.ts

# Output cursor + output-follow NDJSON stream
npx vitest run test/unit/agent-output.test.ts

# Provider-owned project move (opens a database)
npx vitest run test/unit/core/project/move.test.ts test/unit/commands/project/move.test.ts

# Full gate (always run before commit)
npm run test:unit
npx tsc --noEmit -p .
```

Real-agent / tmux behavior (startup, resume, OSC color responder, install
bootstrap) is covered by `npm run test:integration`, which reinstalls first.
App-side consumers of the CLI JSON/stream surfaces have their own suites under
`app/server` (e.g.
`npx vitest run agent-output history session-summary`); changing a CLI surface
shape should re-run those too.

## Project Structure

```
src/
  main.ts                   # dispatcher; early `agent hook-event` branch (the hook contract, not a code split)
  package-root.ts           # the one package-relative expression: shipped assets + "am I the executable"
  commands/                 # per-area handlers (agent/, align/, plan/, project/, schedule/, task/, worktree/, and one file each for the others)
  lib/core/                 # shared core primitives
    result.ts, errors.ts, json.ts, args.ts
    paths/                  # yaco-cli/core/paths (exports)
    task/                   # yaco-cli/core/task (exports)
    worktree/               # slug-keyed git worktree lifecycle (spawn-based, no shell)
    agent/                  # agent runtime (model, providers, state, hooks, lifecycle, tmux, ...)
scripts/
  agent-wrapper.sh          # sole shell artifact (installed verbatim by yaco install / yaco agent hooks install)
test/                       # unit + integration tests
  unit/                     # envelope + commands/{align,init,install,doctor} + core/{paths,task,worktree}
  integration/              # tmux-backed + task CLI/parity + worktree lifecycle + install bootstrap
doc/main/cli/               # CLI SOTA docs
doc/dev/cli/                # CLI workflow docs
doc/progress/cli.md         # Imported CLI history
```

## Conventions

- **Runtime**: Node 24.15+ (TypeScript, type-stripped at load). One runtime dependency, `smol-toml` — Node has no built-in TOML parser and the Codex trust gate has to read `config.toml`. Adding a second is a distribution decision, not a convenience: see [doc/main/cli/install.md](../../main/cli/install.md#bootstrap-dependencies).
- **Commits**: conventional commits (`feat:`, `fix:`, `refactor:`, etc.)
- **Max 400 lines/file** — extract when larger
- **No hardcoded secrets** — env vars for sensitive data
- **Shell Boundary**: only `cli/scripts/agent-wrapper.sh` is shell. Everything else (including the hook-event handler) is TypeScript.

## Ecosystem

-> See: [doc/main/architecture.md](../../main/architecture.md) for the monorepo dependency map.
