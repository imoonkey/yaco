---
name: yaco-worktree
description: Git worktree lifecycle for task-isolated execution via the `yaco worktree` CLI — create/reuse, merge up the worktree/branch DAG, clean up. Use when a task carries a `worktree` slug or /orchestrate needs an isolated checkout.
metadata:
  yaco-dependent: "true"
---

Operation manual for `yaco worktree`. `/orchestrate` decides *when* to create, gate, merge and clean
up; this skill owns *how*. The worktree/branch DAG mirrors the task DAG:

- **1 runnable leaf = 1 worktree = 1 branch**: `<primary>/.yaco/worktrees/<slug>` on `task/<slug>`.
  The slug is the task id, or the task's `worktree` field; it is
  never inherited, and no two runnable leaves share one.
- **1 integration milestone = 1 worktree/branch** that its children merge into. A milestone is one
  when its `acceptCriteria` is non-empty: the children must be verified *together*. Leave it empty on
  a pure grouping milestone (no "all children done" boilerplate); that one owns no worktree.
- **The main checkout never executes a leaf.** It is the orchestrator's home and the transport to `main`.

Pass `--json` on every call (`{ok,data}` / `{ok,error}`). Work that spans repos uses the **same slug** in each repo; create, merge
and clean up each one independently.

## Target

> **target = the nearest ancestor that is an integration milestone; if none, `main`.**

A leaf's worktree is created off its target **at dispatch**, so the base has every predecessor that
merged up. The target must exist first: for a milestone, create its worktree off *its own* target.

**One writer per target**: branch-create, merge and resolver on the same target run one at a time;
different targets run in parallel.

## Create

```bash
yaco worktree create <milestone-slug> --base <parent-target> --json     # only for a milestone target
worktree_path="$(yaco worktree create <slug> --base <target-branch> --json | jq -r .data.path)"
```

`--base` defaults to `main` (`master` in a repo without `main`). A base that only `origin` has works for create; a local merge and cleanup need `git branch <base> origin/<base>` first. Create is idempotent: it **reuses** the worktree of the same slug and
repairs a missing plan link. A path that git does not register fails; create never deletes it.

A new worktree gets two things:

- **The plan.** A private plan (`/yaco-paths` → Plan privacy) is a link to the primary's, so every
  worktree shares one live task graph. Never link it by hand, and **never remove `.yaco/plan/` with a
  trailing slash: that deletes the shared graph through the link** (removal of the whole worktree is
  safe). If create fails because a real directory or a stale link is at the plan location, migrate its
  content, remove it, create again.
- **Dependencies**, from the repo's `scripts/worktree-provision.sh`, if it exists and is executable.
  They are usually **shared** with the main checkout (`node_modules`, `.venv`, build caches), so a
  task that changes them (`npm install <dep>`, `pip install`) must declare `resources`, e.g.
  `["node_modules"]`, to serialize against its peers; never copy a `.venv` instead, it is not
  relocatable. In a workspaces monorepo, a `node_modules` linked whole resolves workspace imports to
  the **main checkout's branch, with green tests**: check with the toolchain's resolver. The hook runs
  from the main checkout's copy, and on reuse only until it succeeded one time; to repair a worktree, run it from the worktree
  root with that path as `$1`.

## Merge up

| target | transport |
|--------|-----------|
| milestone | native git: `cd <target-worktree> && git merge task/<leaf>` |
| `main` | `yaco worktree merge <slug> --mode pr --json` — push + open a PR |
| `main` | `yaco worktree merge <slug> --mode local --json` — rebase + fast-forward |

- **Never use `yaco worktree merge` for a milestone target.** It is built for `main`: `--mode local`
  checks out the base *in the primary*, and git refuses a branch that is live in another worktree.
- **`--mode local` needs the primary parked on a clean base.** If you can't guarantee that, use
  `--mode pr`, or merge the leaves into a root integration branch/worktree that later goes to `main`.
- **An open PR is not integrated.** The leaf is terminal only after the PR **merges**.
- A `cancelled` leaf does not merge.
- **A milestone** goes up by the same rule, one level higher, once all its children are integrated
  and its `acceptCriteria` pass in its worktree. A fail is a gate miss: bounce or resolve, don't merge.

## Conflict resolution

Git hunks decide what conflicts, not the `scope` field. The usual cause is two leaves without
`depends` that edit the same region of one target. **Dispatch a resolver agent in the target's
checkout** (`/yaco-agent`); its default strategy is **keep both intents, make both work**.

- **Context**: the incoming leaf's task contract, the contracts of the relevant merged leaves, the
  `git merge-base` diffs of both sides, the conflicted files and the current target diff — not just
  conflict markers.
- **Resolver gate**: `/verify` + the acceptCriteria of the incoming leaf, the relevant merged leaves
  and the milestone (if any) + affected `/qa` + an independent review of the resolution diff. Green is
  a floor, not a proof: for an intent with no observable criterion, the resolver writes one or escalates.
- **Escalate rarely**: after 3 rounds with no real progress, set the **triggering leaf** `blocked`,
  `blockReason: "merge-conflict"`; the milestone's state is derived. Otherwise reserve
  `blocked`/`requireHumanReview` for irreversible or outward actions, product calls, external
  credentials, or an unobservable intent.

## Cleanup

Clean up only after the branch has landed (`--mode pr`: when the PR merges), and end the worker and
reviewer sessions first (`yaco agent kill <handle>`): a session, also a crashed one, keeps its worktree.

```bash
yaco worktree cleanup --merged [--base <target>] --json         # preview: delete or keep, with the reason
yaco worktree cleanup --merged [--base <target>] --yes --json   # delete the merged ones
yaco worktree cleanup <slug> [--base <target> | --force] --json # one worktree; --base: the branch that it merged into
```

- `--merged` compares with `main`/`master`; for leaves merged into a milestone, pass `--base task/<milestone>`.
  It keeps every worktree that is unmerged, changed, locked or new, or that has a local `.env*` file.
  **Read the preview before `--yes`.**
- `cleanup <slug>` refuses a worktree with a session, changes, local ignored files (`.env*`,
  a plan folder, a git repository), commits that no ref has, or a branch that is not merged into the
  base, and says why. A refusal deletes nothing. After a merged PR, first `git pull` in the main checkout;
  a squash or rebase merge needs `--force`.
- **`--force` discards local state, unmerged commits and the folder of a session.** Use it only deliberately.
