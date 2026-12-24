---
name: implement
description: Full implementation workflow — plan, phased build, review, verify. Use for any non-trivial feature or system design.
---

# Implement

`/implement [goal or task reference]` — drive a goal (system design, feature, refactor) from plan to done.

A **task reference** (task id or design-doc path) carries scope · acceptCriteria · depends — that is your contract. A freeform **goal** first opens a task into the **active** set to hold it; completing auto-archives it.

## Principles

Think like Linus Torvalds. Beyond the global rules: use `/ultra-think` for critical or complex design decisions.

**A step earns its cost.** The recipe's order is fixed; what each step spends is not. Code that ships gets every step in full; a demo, prototype, or spike gets the shortest pass that shows it correct and simple. Stated intent (user, task, CLAUDE.md) decides; unstated, assume it ships.

## The recipe

Each step invokes the skill it names, the boring tail included. How you run it is yours.

1. **Plan** — write it to a file: phases, affected files, key design decisions. Each phase is independently committable; a reasonable scope is one phase.
2. **Build, per phase** — implement → `/verify` what the phase changed → fix until green; then commit, leaving the branch buildable. Use a fresh subagent where you can; `/simplify-code-arch` always, `/tdd` and `/coding-standards` when the logic warrants.
3. **`/qa`** — once, after all phases land, over the user flows the change affects; `/verify` never replaces it.
4. **Completeness** — re-read the whole diff against the goal for what you never built: only this step catches what is *absent*. A gap sends you back to step 1.
5. **`/code-review`** — one, over the complete change.
   - The reviewer did not write the code — a fresh subagent at least, the *other provider* when the stakes warrant (`yaco agent start <other-provider> "..." --wait`, then `yaco agent kill`; a worker may spawn its own).
   - Another round only while a critical or high finding is open, over the fixes alone. A finding is settled by changing the code, or by persuading the reviewer.
6. **`/update-doc`** — `docs/` (`yaco paths project --json` → `docs`), project-local skills in `./.claude/skills/*`, and the PROGRESS trace (`docs/PROGRESS.md` if the project keeps one, else `<plan>/PROGRESS.md`). Milestone-scale work also gets `/impl-summary`.
7. **Finish** — the complete checks: `yaco gate` until all-green (verify · doc · review · qa), or `/verify` over everything in a repo without `scripts/gate.sh`. A leaf that merges into a milestone skips this; the milestone does it.

**A failed check** is work still owed: fix it, then repeat only what failed and what the fix touches, `/qa` flows included.

**Evidence** is filed only for a gate or an orchestrator to read. Then save each review and qa report in the `/yaco-paths` bundle home, named `*review*` / `*qa*` and headed `reviewed_sha: <commit checked>`; a review also names its reviewer, base and scope, verdict, and unresolved critical/high count. Later code makes a report stale: an independent look at that diff alone updates the sha. Where no gate runs, also save the check output.

Compact at phase boundaries (`/yaco-agent` → Context). Recording task-graph status is not `/implement`'s job.
