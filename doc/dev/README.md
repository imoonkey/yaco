# Development Workflows

Root map for YACO development guides.

| Area | Guide | Scope |
|------|-------|-------|
| Workflow app | [app/workflow.md](app/workflow.md) | Server/UI run, build, services, tests |
| CLI | [cli/workflow.md](cli/workflow.md) | CLI dual-artifact build, install, unit/pack/integration tests |
| Agent config | [agent-config/workflow.md](agent-config/workflow.md) | Skill maintenance and global config workflow |

Run root commands from the monorepo root unless a guide explicitly changes
directory.

## Repo-wide gates

Two pure-shell scripts at the repo root, resolved by hardcoded path (same
convention as `scripts/worktree-provision.sh`):

| Script | Purpose |
|--------|---------|
| [`scripts/verify.sh`](../../scripts/verify.sh) | Single verify entry: 11 steps in four stages (below). Names each failing step, stops the steps that still run, and exits non-zero. The CLI's four steps are separate because `npm run test` passes on code that neither type-checks nor builds. |
| [`scripts/gate.sh <base>`](../../scripts/gate.sh) | Floor-from-diff aggregator. Computes `git diff <base>..HEAD`, maps touched paths to the checks they owe (code→`verify`+`review`, `app/ui`→`qa`, any change→`doc`), runs every owed check, and prints a one-line JSON summary `{verify,doc,review,qa: pass\|fail\|skip}` as the **last stdout line**. Any `fail` → non-zero exit. |

The stages of `verify.sh` run one after another; the steps in a stage run at the
same time:

1. `cli` build, because the server test reads `cli/dist`.
2. The two hermetic shell tests (`tools/claude-usage-keepalive.test.sh`,
   `scripts/worktree-provision.test.sh`), `cli` typecheck and test,
   `codex-transcribe` typecheck and test, `app/ui` lint, root build.
3. `app/server` test, alone: `tasks-read-starvation.test.ts` measures time and
   fails beside other steps. Load from outside `verify.sh` can make it fail too.
4. `cli` pack smoke, alone: `prepack` deletes `cli/dist` and builds it again.

**The same content runs one time.** A green run on a clean tree leaves a record in
the git folder (`verify-passed/`), which all worktrees share. The next run on the
same content prints one line with the time of that pass, and exits 0. `gate.sh`
and `yaco task set … done` get this too.

- The key holds the git tree (not the commit; `verify.sh` is in the tree), the
  lockfile of the installed `node_modules` and the name and target of each link in it, the
  operating system, the versions of Node, npm, git and tmux, and the paths of these tools and of
  `claude` and `codex`.
- A changed file, an untracked file that is not ignored, a file that git skips
  (sparse checkout), an ignored file in a source folder (`src`, `test`, `tests`,
  `scripts`, `tools`, `agent-config`), or a part of the key that is not known turns the record off:
  such a run reads none and writes none. A run writes none when the content is
  different at its end, or when it is red. A red run also removes an old record.
- `VERIFY_FORCE=1 bash scripts/verify.sh` runs all steps. It works through
  `yaco gate` too.
- CI always runs all steps: `ci.yml` calls the component commands, not `verify.sh`.
  `verify.sh` also ignores the records when `CI` is set.

A record does not prove what is not in the key:

- `tasks-read-starvation` measures time and reads the real plan data, which is not
  in the tree. Force a run to measure it again.
- Other environment variables, ignored files outside the source folders such as `.env`, a hand edit inside an
  installed package (its own `node_modules` too), and a file that changes and changes back
  during the run.
- A skipped run does not build: `cli/dist` can be old or missing in this worktree.

A new step goes into stage 2, unless it measures time, or reads or writes the
build output of another step. The output of a step prints as one block when the
step ends. The script must work with bash 3.2, the version of macOS.
`scripts/verify.test.sh` is its hermetic test; pass the path of another bash to
test with it.

`node scripts/comment-share.mjs` gives the share of comment lines for each package (`--files`: for each file). `--proof <before> [<after>]` fails when two commits differ in more than comments; directives such as `eslint-disable` count as code. `scripts/comment-share.test.mjs` is its test.

## Worktrees: share the dependencies, never the workspace links

A git worktree does not carry the gitignored `node_modules`, so
[`scripts/worktree-provision.sh`](../../scripts/worktree-provision.sh) — run by
`yaco worktree create`, cwd = the new worktree — gives it the main checkout's
dependencies. **The content of the files is shared; the folders and the workspace
links are not.**

npm writes the workspace self-links inside `node_modules` **relative**
(`yaco-cli -> ../cli`), and a relative symlink resolves against its *physical*
location. So `ln -s <main>/node_modules <worktree>/node_modules` — the obvious
share — makes every workspace import in
that worktree resolve to the **main checkout's source, on a different branch**.
Nothing in a test run reveals it. The suite goes green against code the branch does
not contain, a CLI change made on the branch is invisible to the branch's own
`app/server` tests, and an `app/server` change is validated against a stale CLI.

The script makes real folders, with a hard link for each file (`cp -al`; on macOS an
APFS clone). A symlink is copied verbatim, so a relative one points into the worktree.
Cost on Linux: about 0.6 s and 14 MB for each worktree; a real `npm ci` takes 15 s and
608 MB.

**Never link a folder of the main tree into a worktree.** npm goes through such a link
and deletes packages of the main checkout, also when only the scope folders are real and
the links are one level down. With hard links, an install in a worktree changes only that
worktree: npm deletes and renames, and does not write into a file. What tools do write in
place is not shared: `.package-lock.json` is a copy, and caches (`.vite`, `.tmp`) are left
out.

Limits on Linux: the worktree must be on the file system of the main checkout, as
`.yaco/worktrees` is. A write in place into a package file (`echo >> node_modules/x/y.js`) still
changes that file everywhere. `npm rebuild` does this to four generated makefiles of
`node-pty`, with the same content.

| Situation | What to do |
|---|---|
| Audit a worktree without changing it | `bash scripts/worktree-provision.sh --check` — exits non-zero when a workspace package resolves to another checkout, or when links lead into the main tree |
| A worktree provisioned before this change, or `Cannot find module` after main installed a new dependency | `bash scripts/worktree-provision.sh` from the worktree root, while nothing runs there. It replaces each `node_modules` of the worktree with main's current one; packages that only the worktree had are gone |
| The branch needs another dependency | `npm install` in the worktree |
| `yaco worktree create` still produced the old layout | The hook runs from the **main checkout's** copy of the script, so a change to it only reaches new worktrees once it lands on `main`. Repair the worktree by hand as above |

Two guards keep it honest, both wired into `scripts/verify.sh`: the script's own
self-check fails if `node_modules/<name>` of a workspace package is not that package's
directory in the worktree; and
`app/server/test/workspace-resolution.test.ts` asks vite's
resolver for every workspace specifier `app/server` imports.
`scripts/worktree-provision.test.sh` is a hermetic test of the script.

The plan store follows a different rule: yaco's `.yaco/plan` is a private repo
(it has a `.git`), so it is repo-global mutable state and is shared whole.
`yaco worktree create` (worktree at `.yaco/worktrees/<slug>`) creates a relative
link from the worktree's `.yaco/plan` to the primary's. Re-running the same
create repairs a missing link in place. It refuses a real directory or stale
link so artifacts are never silently overwritten. Do not hand-link the plan
location: the relative depth must come from `create`. Migrate any local plan
artifacts first, remove the old location, then re-run `yaco worktree create`.
(A project whose plan is tracked in the host repo gets the branch's own copy
instead — -> See: [main/cli/worktree.md](../main/cli/worktree.md).)

Whole-worktree cleanup unlinks that link safely. Never append `.yaco/plan` and a
trailing slash to a recursive remove command: that spelling follows the link
into the shared task graph. Use `yaco worktree cleanup <slug>`.

**A fresh worktree needs no build for the `app/server` tests or for E2E.** Both resolve
`yaco-cli/*` and `yaco-codex-transcribe` to their source: vitest by itself, a started
server through `--conditions=development`. Without that condition plain Node takes
`dist/`. `tasks-read-starvation.test.ts` skips itself, with a message, until
`npm run build:bundle` ran in `cli/`; `scripts/verify.sh` builds the CLI first.

## Continuous integration

[`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) runs on pushes to `main`
and on every pull request, also for a change of docs only: a cli test checks the links
of the tracked docs, without the progress history. Four `ubuntu-latest` jobs run at the
same time, Linux only:

| Job | Step | Command |
|-----|------|---------|
| `cli` | cli typecheck | `cd cli && npm run typecheck` |
| | cli build | `cd cli && npm run build` |
| | cli tests | `cd cli && npm run test` |
| | cli pack smoke | `cd cli && npm run test:pack` |
| `server` | cli bundle | `cd cli && npm run build:bundle` (`tasks-read-starvation.test.ts` needs it) |
| | app/server typecheck | `cd app/server && npm run typecheck` |
| | app/server tests | `cd app/server && npm test` |
| | codex-transcribe typecheck | `cd packages/codex-transcribe && npm run typecheck` |
| | codex-transcribe tests | `cd packages/codex-transcribe && npm test` |
| `ui` | app/ui lint | `cd app/ui && npm run lint` |
| | app/ui typecheck and build | `cd app/ui && npm run build` (`tsc -b && vite build`) |
| `ui-tests` | app/ui tests | `cd app/ui && npm test` |

These are the same commands the README gives contributors, so a local pass and a CI pass
mean the same thing. Only the number of Vitest workers is different
(`VITEST_MAX_WORKERS`). `scripts/verify.sh` leaves the unit tests of the UI
(`cd app/ui && npm test`) to CI.

Each job installs only the workspaces that it checks. A job whose code imports one more
workspace names it in its `npm ci` line. A lockfile that does not match any
`package.json` of the repository fails all jobs.

A new push to a pull request cancels the run before it. Pushes to `main` cancel nothing.

**The Playwright e2e suite is deliberately not run.** Four specs are red on `main`
(session-search ×2, task-graph detail panel, workspace draft persistence). Run it
locally with `cd app/ui && npx playwright test`. `cli`'s `test:integration` is also
excluded: it shells out to `tools/install.sh`, which mutates `~/.claude`, `~/.codex`,
and `~/.yaco`.

`gate.sh` derives the check set from the diff, not from which task is in flight —
the work can't dodge a gate by misclassifying itself. v1 is stateless; `review`/`qa`
are existence + **freshness** checks — a `.yaco/plan/` artifact whose own `reviewed_sha`
is an ancestor of HEAD with no code (`review`: `^(src|cli|app|tools|packages)/`) / no `app/ui`
(`qa`) touched since, so a docs/plan-only tail keeps a review valid while a later
code commit correctly stales it. A diff that touches only `doc/` and `.yaco/plan/`
is doc-only (`^(doc|\.yaco/plan)/`). The thin `yaco gate` verb wraps these scripts
([`main/cli/gate.md`](../main/cli/gate.md)), and the skills call them: `/verify` runs
`scripts/verify.sh`, `/implement` self-checks with `yaco gate` when its change goes to `main`,
and `/orchestrate` gatekeeps on its result, for a milestone after its leaves are merged. `scripts/gate.test.sh` is a hermetic test of the floor mapping.
