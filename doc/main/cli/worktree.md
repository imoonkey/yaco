# Worktree Subcommand

> Last updated: 2026-12-25 (qs110-finish-work)

The `worktree` area provisions, merges, and cleans up git worktrees keyed
by task slug.

The pure library lives under `cli/src/lib/core/worktree/`; CLI handlers in
`cli/src/commands/worktree/` wrap it with the `--json` envelope and strict
per-subcommand flag validation. All git/gh plumbing goes through
`node:child_process` `spawnSync` with an explicit argv array — **no shell
strings, no command-injection surface**.

## Files

| File | Surface | Notes |
|------|---------|-------|
| `convention.ts` | `worktreePath(repoRoot, slug)`, `worktreeBranch(slug)` | `<repoRoot>/.yaco/worktrees/<slug>` (`WORKTREES_DIR` from `paths/project.ts`); branch is `task/<slug>`. Exported via `yaco-cli/core/worktree` and imported by `app/server`. See [convention export](#convention-export). |
| `slug.ts` | `validateSlug` | Lowercase alphanumeric + hyphens, no leading/trailing hyphen. Throws `CliError(USAGE)`. |
| `git.ts` | `runGit`, `resolveRepoRoot`, `branchExists`, `isDirty`, `isWorktreeRegistered`, `ensureExcluded`, `GitResult` | Thin spawn wrapper. `runGit` answers with status 128 when `plantedRepositoryError` finds a fault, and sets `safe.bareRepository=explicit`. The repo root comes from `git rev-parse --git-common-dir`, made absolute in the code because git 2.30 and older have no `--path-format`, so linked worktrees still target the primary checkout. When a `.git` file names a folder beside it (`proj/.git` → `proj/.bare`), the root is `proj`. `ensureExcluded(repoRoot, entry)` appends a line to the host's shared `info/exclude` (resolved via `git rev-parse --git-path`); shared with `yaco plan init`. |
| `planted-repository.ts` | `plantedRepositoryError(cwd)` | The error when git would take a folder that only has the layout of a git directory for the repository, else null. Holds with each version of git. Exported, and used by `app/server`. -> See: [security.md](../app/security.md#git-command-safety) |
| `pr.ts` | `createPullRequest` | `gh pr create --fill` with captured stdio. URL extracted by regex from gh's stdout (or stderr fallback). |
| `base.ts` | `rememberBase`, `rememberedBase` | The branch that a worktree began at, in the file `yaco-base` of its git folder, so that it goes with the worktree. A `create` with `--base` on a worktree that is there changes it. |
| `checkouts.ts` | `listCheckouts` | The checkouts of `git worktree list`, for `merge` and `cleanup`. |
| `create.ts` | `createWorktree`, `CreateResult` | Idempotent create + reuse + branch reattach. Writes the `/.yaco/worktrees/` exclude, provisions the plan per its privacy state on create and reuse, then runs `<repoRoot>/scripts/worktree-provision.sh` (if present + executable) on first create, and on reuse until it succeeded one time. |
| `merge.ts` | `mergeWorktree`, `MergeMode`, `MergeResult` | Two modes: `pr` (push + `gh pr create`) and `local` (rebase + ff-merge). |
| `cleanup.ts` | `cleanupWorktree`, `CleanupResult` | All checks, then `git worktree remove` and `git branch -D`; `--force` skips the checks for work that would be lost. Tolerant of partially-cleaned state. |
| `cleanup-merged.ts` | `cleanupMerged`, `CleanupMergedResult`, `MergedRow` | Delete or keep for each linked worktree, with the reason; deletes only on a run. -> See: [cleanup --merged](#cleanup---merged---base-branch---yes) |
| `keep-reasons.ts` | `sessionReason`, `changesReason`, `localFilesReason` | What both forms of cleanup keep a worktree for. |
| `index.ts` | Re-exports `validateSlug`, `worktreePath`, `worktreeBranch`, `plantedRepositoryError` — nothing else | The published `yaco-cli/core/worktree`. Everything that *does* something to a worktree spawns git or gh synchronously and reads `process.cwd()`, so it fails export eligibility and is imported from its own module by `cli/src/commands/worktree/*`. -> See: [exports.md](exports.md) |

## CLI surface

```
yaco worktree create  <slug> [--base <branch>]                   [--json]
yaco worktree merge   <slug> [--mode pr|local] [--base <branch>] [--json]
yaco worktree cleanup <slug> [--base <branch>] [--force]         [--json]
yaco worktree cleanup --merged [--base <branch>] [--yes]         [--json]
```

- **Slug**: lowercase alphanumeric + hyphens, no leading/trailing hyphen.
- **Branch** is always `task/<slug>`.
- **Worktree path** is `<repoRoot>/.yaco/worktrees/<slug>` where
  `<repoRoot>` is resolved per-invocation from cwd via `git rev-parse
  --git-common-dir`. The location is fixed (no config).
  Cross-repo: each invocation owns a single repo; the same slug in two
  separate repos succeeds independently.
- **Strict flags**: each subcommand rejects any flag outside its allowed set
  (`--json` / `--help` always allowed) with `USAGE` exit 2. Allowed sets:
  - `create`: `--base`
  - `merge`: `--base`, `--mode`
  - `cleanup <slug>`: `--base` or `--force`
  - `cleanup --merged`: `--base`, `--yes`; no slug

There is **no** `yaco worktree list` / `status` command. A worktree is a git
object, so `git worktree list` and `git -C <resolved-worktree-path> status` are its
canonical readers; `worktree merge` already guards a dirty worktree, so agents
do not need a status verb. `worktree --help` and the `/yaco` skills point ad-hoc
inspection at those git commands.

## Convention export

The slug↔path↔branch templates live in exactly one place — `convention.ts`:

```ts
export const worktreePath = (repoRoot: string, slug: string): string =>
  join(repoRoot, WORKTREES_DIR, slug);
export const worktreeBranch = (slug: string): string => `task/${slug}`;
```

Both are re-exported from the `cli/src/lib/core/worktree/index.ts` barrel and
published over the workspace exports map as `yaco-cli/core/worktree`
(`cli/package.json#exports`), together with `validateSlug` — and that is the
whole export. `create.ts`, `merge.ts`, and `cleanup.ts` call the same helper,
so the container is never re-spelled inside the CLI, but those three are
behind the subprocess boundary rather than on the barrel. `convention.ts`
imports `WORKTREES_DIR` from `paths/project.ts`, so that file (and its
`node:fs` import) is part of the `./core/worktree` closure.

`app/server/src/lib/worktree.ts` imports `worktreePath` / `worktreeBranch` from
`yaco-cli/core/worktree` instead of hardcoding `.yaco/worktrees/<slug>` and
`task/<slug>`. The app's git-status aggregation (dirty / ahead-behind, async +
batched, safe-defaulting on git failure) stays in the app; only the convention is
shared.

### `create <slug>`

- Every run first ensures `/.yaco/worktrees/` is a line in the host's shared
  `info/exclude`, so checkouts never show up in the host's `git status`.
- Idempotent: an existing `.yaco/worktrees/<slug>` registered with git is reused
  (`reused: true`). Any existing path not registered by git is `CONFLICT`:
  create never assumes an arbitrary directory is disposable.
- If only the branch already exists (partial cleanup left it behind), the
  worktree attaches to it. Otherwise `git worktree add --no-track -b task/<slug> <base>` (the local branch `<base>`, else `origin/<base>`, else what git finds for the name)
  creates branch + worktree.
- After successful `git worktree add`, runs
  `<repoRoot>/scripts/worktree-provision.sh` (if present and executable),
  cwd-ing into the new worktree and passing the worktree path as `$1`.
  stdout/stderr are captured so the dispatcher's envelope channel stays
  pristine; a non-zero exit surfaces as `IO` (exit 1) with the captured
  output in the message. Non-executable scripts are silently skipped.
  The worktree stays after a failure, and the next `create` provisions it again
  until that succeeds one time. `yaco-provision-pending` in the git folder of the
  worktree marks this; it holds the PID of the process that provisions, so a
  `create` during that time does not run the hook a second time.
  The CLI owns the hook, never its policy: what this repo's script shares and
  why a non-zero exit is a designed signal rather than a mishap is
  [dev/README.md](../../dev/README.md#worktrees-share-the-dependencies-never-the-workspace-links).
  The hook is read from the **repo root**, so an edit to it reaches new
  worktrees only once it lands on the base branch.
- Before the stack-specific hook, create provisions the plan (`provisionPlanStore`)
  by the primary's privacy state — the same table as [plan.md](plan.md#privacy-is-state):

  | primary `.yaco/plan` | worktree gets |
  |---|---|
  | has `.git` (private) | a **relative** symlink `.yaco/plan` → the primary's plan |
  | no `.git` (tracked, or a plain dir) | the branch's own copy — nothing is done |
  | absent | nothing |

  In the private case the link is computed between physical paths
  (`realpath` of the link's parent and of the target), so a branch that
  symlinks `.yaco` elsewhere in the tree still gets a working link. Reuse
  validates or repairs a missing link without recreating the worktree. An
  existing real directory or a link resolving to another target is `CONFLICT`
  and is never overwritten. After validation, `/.yaco/plan` is added to the
  shared `info/exclude` without a trailing slash (a directory-only pattern
  would not match the link). A missing exclude file is the normal zero state
  and is created.

Result: `{ slug, branch, path, base, reused, hadBranch, remoteBase }`. `hadBranch` = `task/<slug>` was there before.
`remoteBase` = only `origin` has the base. `merge --mode local` and `cleanup` then need a local one first
(`git branch <base> origin/<base>`), or another `--base`; the text of `create` and their refusals say so.

### Writing a provision hook

The hook is a generic mechanism. Which directories to share is the policy of each
repo, because shareable state is stack-specific; the CLI hardcodes nothing.

**Pattern:** link the heavy dependencies that tasks mostly read. This makes a new
worktree fast and cheap. A task that changes a shared directory is not isolated, so
it must declare `resources` (for example `["node_modules"]`) to serialize against
its peers.

- **`node_modules`**: one link per workspace directory
  (`ln -s <main>/node_modules`). **Not in an npm, pnpm or yarn workspaces
  monorepo**: the tree holds relative links to the workspace packages, so one link
  to the whole tree resolves each workspace import to the main checkout, on another
  branch, and the tests stay green. An install in the worktree also goes through a
  link to a folder and changes the main tree. Use real folders with hard links to the
  files (`cp -al`, macOS `cp -Rpc`), and copy what a tool writes in place.
- **`.venv`**: a link shares one venv, and a `pip install` leaks to all worktrees. A
  venv is not relocatable, so never copy it. Isolate a dependency change with
  `resources`, not with a copy.
- **Other stacks** have the same shape: `target/` (Rust), `vendor/` (Go), build
  caches.

A minimal hook finds the main checkout with `git worktree list`. For each heavy
directory, it links `<main>/<dir>` into the worktree when the source exists and the
destination does not. Isolation of ports and other runtime state belongs in code
(for example, a port derived from the worktree path), not in the hook.

At the end, the hook should ask the resolver of the toolchain where the imports of the
worktree land, and fail loudly when the answer is another checkout. Do not read the links
as proof: an incorrect share gives green runs of the wrong source.

To repair an existing worktree after a change to the hook, run the hook from the
root of that worktree, with its path as `$1`.

### `merge <slug> --mode {pr|local}`

The base is `--base`, else the branch that the worktree began at, else `main` or `master`.

Both modes refuse a dirty worktree, and one whose HEAD is not `task/<slug>`:
detached, in a rebase, or on another branch (`CONFLICT` exit 1). `local`
additionally refuses a dirty checkout of the base, and a `--base` that is not a local
branch (`NOT_FOUND` exit 1). It also refuses when the merge would write over an ignored file of
one of the two checkouts, also with a commit in the middle of the branch (`CONFLICT` exit 1, with the names):
git does that without a word. After such a refusal for a file of the checkout of the base, the branch can be rebased already.

- **`pr`** (default): `git push -u origin task/<slug>` then `gh pr create
  --base <base> --head task/<slug> --fill`. gh's stdio is **captured**, not
  inherited — the PR URL is extracted from stdout (or stderr fallback) and
  returned via envelope `data.url`. A pull request that is open already gets the
  pushed commits, and its URL comes back with `existed: true`. gh chatter never leaks into the
  caller's stdout, which remains the envelope's exclusive channel.
- **`local`**: rebase `task/<slug>` onto `<base>` inside the worktree (not when it has all of `<base>`:
  its merge commits then stay), then
  `git merge --ff-only task/<slug>` in the checkout that has `<base>`. When none has it, the
  primary checkout switches to it first, and `switchedFrom` names the branch that it left. The rebase step lets divergent branches (where base
  advanced) still merge cleanly via fast-forward. Rebase conflicts abort
  the in-progress rebase (`git rebase --abort`) and surface `CONFLICT`
  exit 1 with the names of the files; the worktree is never left in a half-applied state.

Result (pr): `{ mode: "pr", slug, branch, base, url, existed }`.
Result (local): `{ mode: "local", slug, branch, base, merged: true, commits, switchedFrom? }`. With `commits: 0` the base
had all commits already.

### `cleanup <slug> [--base <branch> | --force]`

All checks come before the first deletion, so a refusal leaves the worktree and the branch.
Then `git worktree remove <dir>` runs, and the branch goes only at the commit that was checked. `--force` goes past the
checks for work that would be lost, and removes a dirty worktree.

The branch must be merged into `--base`; if not, `CONFLICT`. The default is the branch that the worktree
began at, and `main` (else `master`) when that one is gone or not known. A squash or rebase merge also
counts here: each file that the branch changed is in the base as the branch has it. When the base changed
one of these files later, the branch stays. A branch that has another checkout is a `CONFLICT` too, also with
`--force`, because git does not delete it.

Without `--force` it also keeps, with `CONFLICT`, a worktree that `cleanup --merged`
keeps by its rules 4, 5, 6 and 9 below: a session, changes, local ignored files, or a
state that cannot be read. The message names all the reasons. End its sessions first
(`yaco agent kill <handle>`).

Commits on a detached HEAD that no branch, tag or remote branch has are a
`CONFLICT` too, because they would go with the worktree. The same when its folder is
gone: the message has the `git branch` command that keeps them.

Tolerant of partially-cleaned state: missing directory is skipped, and
its stale entry is removed; missing branch is skipped. The entries of other
worktrees stay, also when their folder is away: such an entry can be the only
place of commits on a detached HEAD. A missing slug entirely returns `removed: { worktree: false,
branch: false }` with no error.

Result: `{ slug, branch, path, removed: { worktree, branch } }`.

The plan link does not make whole-worktree removal recursive into the shared
store: `git worktree remove <dir>` and `rm -rf <dir>` unlink it. The spelling
`rm -rf <dir>/.yaco/plan/` is different: the trailing slash dereferences the link
and can erase the shared task graph. Never manually clean a plan subpath; use
`yaco worktree cleanup <slug>`.

### `cleanup --merged [--base <branch>] [--yes]`

Shows one line for each linked worktree: delete or keep, with the reason. It
deletes nothing without `--yes`.

**Merged** means: the tip of `task/<slug>` is an ancestor of the local branch
`--base` (default `main`, or `master` in a repo that has only that). For the leaves of a milestone, name its branch:
`--base task/<milestone>`. The command does not accept "contained in some other
branch", because two branches at one commit would each permit the deletion of the
other. A squash merge or a rebase merge on GitHub is not an ancestor, so that
worktree is kept; end its sessions, then remove it with `cleanup <slug>`.

A worktree is kept when one of these applies. The first one is the reason:

1. It is not `.yaco/worktrees/<slug>` on `task/<slug>` (an external path, a
   detached HEAD), it is the base, or its branch has another checkout.
2. Git has a lock on it, its folder is missing, or its path goes through a symlink.
3. The current directory is in it.
4. A yaco session has its `sessionPath` in it, whatever its status: a crashed
   session needs the folder to resume.
5. It has uncommitted or untracked files, also if `status.showUntrackedFiles`
   hides them, or it has a `skip-worktree` or `assume-unchanged` file.
6. It has an ignored `.env*` file outside `node_modules` or an ignored `.yaco/plan` folder (a symlink
   does not count), or an ignored folder that can be a git
   repository (a nested one, or a `HEAD` file).
7. It is not merged into the base.
8. Its branch has no commits of its own: the tip is still the first entry of the
   reflog, or there is no reflog. A new worktree is an ancestor of the base too.
9. Its state, or one session state file, cannot be read.

Git deletes all other ignored files (`dist`, `test-results`) with the worktree.

With `--yes`, the command applies the rules again to each worktree immediately
before it deletes that one. Then it runs `git worktree remove` without `--force`,
and `git update-ref -d` with the tip that it checked, so a branch that moved
stays. `git branch -d` compares with the HEAD of the primary checkout and would
refuse a leaf that is merged into a milestone. A failure does not stop the other
rows; the row shows the error and the exit code is 1.

Result: `{ base, worktrees: [{ slug, branch, path, action, reason, removed?, error? }] }`.
On a failure, the same value is in `error.details`.

## Error mapping

| Situation | Code | Exit |
|-----------|------|------|
| Invalid slug | `USAGE` | 2 |
| The current directory was deleted | `ENV` | 3 |
| Unknown flag for subcommand | `USAGE` | 2 |
| `--mode` value not `pr` or `local` | `USAGE` | 2 |
| Not in a git repository | `ENV` | 3 |
| Worktree dir absent on `merge` | `NOT_FOUND` | 1 |
| Dirty worktree (or dirty checkout of the base on `local`) | `CONFLICT` | 1 |
| `merge`: the worktree is not on `task/<slug>` | `CONFLICT` | 1 |
| `merge --mode local` would write over an ignored file | `CONFLICT` | 1 |
| Rebase conflict in `local` mode (rebase aborted) | `CONFLICT` | 1 |
| `cleanup <slug>`: the branch is not merged into the base, or it has another checkout | `CONFLICT` | 1 |
| `cleanup <slug>`: a session, changes or local ignored files in the worktree, or its state cannot be read | `CONFLICT` | 1 |
| `cleanup <slug>`: commits on a detached HEAD that no ref has | `CONFLICT` | 1 |
| `info/exclude` cannot be written | `IO` | 1 |
| `git worktree add`, `git push` or `git checkout` failed | `IO` | 1 |
| `git merge --ff-only` failed | `CONFLICT` | 1 |
| `git worktree remove` failed | `CONFLICT` | 1 |
| `cleanup --merged --yes`: a deletion did not complete | `CONFLICT` | 1 |
| `cleanup`, `merge --mode local`: `--base` is not a local branch | `NOT_FOUND` | 1 |
| `gh` not on PATH | `ENV` | 3 |
| `gh pr create` exited non-zero | `IO` | 1 |
| `gh pr create` succeeded but no PR URL in output | `INVALID` | 1 |
| `worktree-provision.sh` exited non-zero | `IO` | 1 |

## Behavior notes

- An unknown flag of a subcommand is `USAGE`.
- `--mode pr` parses the URL out of the output of `gh`.
- `--mode local` does not run `git pull`: the rebase in the worktree makes the
  fast-forward possible, and a merge command does not touch the network.
- `gh` takes the repo from the git config of the worktree.

## Testing

- Unit: `test/unit/core/worktree/slug.test.ts` — slug acceptance/rejection.
- Unit: `test/unit/core/worktree/plan-provision.test.ts` — the private /
  tracked / absent rows of the privacy table, task-read parity, relative move
  safety, a branch that symlinks `.yaco`, reuse repair, stale link reporting,
  ignore behavior, and guarded destructive-edge fixtures.
- Unit: `test/unit/core/worktree/cleanup-merged.test.ts` — each keep rule, the
  preview, a leaf in a milestone, the shared plan after a deletion, and a branch
  that moves during the deletion, in repos below one `mktemp` root.
- Integration: `test/integration/worktree/worktree.integration.ts` — full
  lifecycle against a tmpdir-based git repo:
  - `create`: directory + branch parity, idempotent reuse, invalid slug
    rejection, `--base` honored, linked-worktree cwd still resolves to
    primary root.
  - `merge --mode local`: simple fast-forward; rebase + fast-forward when
    base has advanced; real-conflict rebase aborts cleanly with `CONFLICT`;
    dirty worktree refused.
  - `merge --mode pr`: PR URL surfaces in envelope; gh chatter never leaks
    into caller stdout (asserted with `not.toContain`); gh failure → `IO`.
    A fake `gh` script on PATH (no network).
  - `cleanup`: removes dir + branch; commits on a detached HEAD refused; unmerged branch refused without
    `--force`; `--force` succeeds; tolerates already-cleaned state.
  - Cross-repo: same slug succeeds independently in two separate repos.
  - Provision hook: sentinel file created; non-executable script skipped;
    non-zero exit → `IO`, and the next `create` runs it again.
  - Strict flag validation: `create --mode`, `create --force`,
    `cleanup --mode`, `merge --force` all `USAGE` exit 2.
