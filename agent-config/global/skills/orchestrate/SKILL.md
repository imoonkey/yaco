---
name: orchestrate
description: Execute active tasks from the project task graph using yaco agent workers. Use when the user wants to run, advance, or check on task execution.
metadata:
  yaco-dependent: "true"
---

Run the task graph (`/yaco-task`): dispatch each runnable leaf to an `/implement` worker
(`/yaco-agent`) in its own worktree, **gate** it by reading evidence, never by redoing the
work, and merge it up the worktree/branch DAG (`/yaco-worktree`). Every `yaco` call passes `--json`.

```mermaid
flowchart LR
  SEL[Select] --> DISP[Dispatch] --> REP[Report] --> GATE{Gate}
  GATE -->|pass| MERGE[Merge up] -->|clean + complete checks| DONE[done] --> SEL
  GATE -->|fail| BOUNCE[Bounce] --> REP
  GATE -->|stuck| BLOCK[blocked]
  MERGE -->|conflict| RES[Resolver] -->|resolved + re-gated| MERGE
  RES -->|stuck| BLOCK
```

## Select

A task in the active workset (`yaco task list --json`) is runnable when:

- it is a `ready` **leaf** (no task names it as `parent`)
- every `depends` is terminal (done/cancelled) **and already in the leaf's merge target**. A
  predecessor merged elsewhere is an authoring error: skip and flag (fix: one shared integration
  milestone, or depend on the whole milestone)
- its `resources` are free: not held by running or already-picked tasks, or by processes
  outside the project (`lsof -i :9222`)
- its slug (the `worktree` field, else the task id) is unique among runnable leaves, else flag it

Dispatch **every** runnable leaf in parallel: merges settle overlapping `scope`, only
`depends` orders. When slots or resources are scarce: higher priority,
then disjoint scopes, fewer depends, smaller estimate, alphabetical.

## Dispatch

```bash
primary="$(git rev-parse --show-toplevel)"   # run from the primary checkout
# Target = the nearest integration-milestone ancestor's branch, else main.
yaco worktree create <milestone-slug> --base <parent-target> --json   # only for a milestone target
target="task/<milestone-slug>"                                        # else: target="main"
cwd="$(yaco worktree create <slug> --base "$target" --json | jq -r .data.path)"
base="$(git -C "$cwd" rev-parse HEAD)"       # the task's work is $base..HEAD
yaco task set <task-id> --data '{"state":"running"}' --repo "$primary" --json
cd "$cwd" && yaco agent start claude "/implement <task-ref> — <task-context>" --name "w-<task-id>" --json
yaco task attach <task-id> w-<task-id> --repo "$primary" --json
```

- **The prompt** carries the title, acceptCriteria, design-doc path, scope, merge target, `$base`, stated intent (demo), and the contract: **finish the recipe, report to `<your handle>` as `/yaco-agent` → Talking between agents says, stop — never mark the task `done`**. A leaf without code (docs, design, planning) gets its task prompt directly, without `/implement`.
- **The live task graph is the primary's**: `--repo "$primary"` on every `yaco task` call. If the host repo tracks the plan (`/yaco-paths` → Plan privacy), commit each graph change before merging (`git -C "$primary" commit -m "chore(plan): <task-id>" -- .yaco/plan`): the merge refuses a dirty primary.
- **Then end your turn.** A worker's report wakes you to gate; it is no proof.

## Gate

Check in its cwd; never trust the worker's word:

1. **The checks are green** on HEAD, with a clean tree. Target `main` → `yaco gate --base "$base" --json`: no `data.checks` entry (`verify · doc · review · qa`) is `fail`, `data.dirty` is false. Target a milestone, or no `scripts/gate.sh` → read the saved check output and the doc, review and qa evidence the diff owes.
2. **Every acceptCriteria item checks out** — file → `test -f`; command → run it, check the exit; observable → read the files or `git diff $base..HEAD`.
3. **The review counts**, if one is owed — its artifact header (`/yaco-paths` bundle home) names a reviewer other than the worker, covers this diff, and leaves no critical/high open. The gate checks only existence and freshness.

Then:

- **Pass** → merge up; with `requireHumanReview: true`, wait in `blocked` / `blockReason: "human-review"`.
- **Fail** → bounce: `yaco agent send w-<task-id> "<what is missing or failing> — finish it" --json`, and gate again at its report. You never fix.
- **Stuck** — ~3 bounces without progress, or a human's decision → `blocked` / `blockReason: "verification-failed"`.

## Merge up

`done` means merged, **after complete checks of the leaf or its milestone**. `/yaco-worktree` owns the mechanics:

1. Merge `task/<leaf>` into its target. Clean → `done` in `main`; in a milestone still `running`, `note: "landed <sha>"`. Clean up its worktree once `done`.
2. Conflict → a resolver in the target checkout, then the resolver gate. Green → as clean; ~3 rounds stuck → the **triggering leaf** (not the milestone) `blocked` / `blockReason: "merge-conflict"`.
3. **Milestone gate** — when only landed leaves hold up the rest, and before merging up: a fresh agent renews stale review and qa over the merged diff (read them as in Gate), then `yaco gate` in the integration worktree (no `scripts/gate.sh` → full `/verify`), and at the end its `acceptCriteria`. Green → landed leaves are `done`, set from `$primary`; red → the worker at fault merges the target in and fixes; merge that up, gate again. All children terminal → merge up.
4. Deploy or push once, at the end, and only a commit that passed the complete checks.

## Continue

After each batch, select again; keep every session (yours too) within budget (`/yaco-agent` → Context). Stop only when:

- a `requireHumanReview` leaf is waiting — report it; the human **approves** (→ merge up), **requests changes** (→ `ready` + note) or **abandons** (→ `cancelled`)
- three tasks in a row failed — report them
- nothing is runnable or landed — report final status and each `blocked` task with its reason (never unblock them); if a milestone landed, write its `/impl-summary` into the bundle home
