/** `yaco worktree cleanup <slug>` — remove worktree dir + branch.
 *
 *  Conservative by default: refuses to delete an unmerged branch (`git
 *  branch -d` semantics), and a worktree with a yaco session, changes or local
 *  files (`keep-reasons.ts`). `--force` switches to `git worktree remove
 *  --force` and `git branch -D`. Tolerant of partially-cleaned state
 *  (missing dir, missing branch) — each step is independent.
 */

import { existsSync, realpathSync } from "node:fs";

import { CliError, ErrCode } from "../errors.ts";
import { branchExists, resolveRepoRoot, runGit } from "./git.ts";
import { changesReason, localFilesReason, sessionReason } from "./keep-reasons.ts";
import { validateSlug } from "./slug.ts";
import { worktreeBranch, worktreePath } from "./convention.ts";

export interface CleanupOptions {
  force?: boolean;
  /** The local branch that must have all commits of the worktree's branch. Without it,
   *  git compares with the upstream of the branch, or else with HEAD of the primary checkout. */
  base?: string;
  cwd?: string;
}

export interface CleanupResult {
  slug: string;
  branch: string;
  path: string;
  removed: {
    worktree: boolean;
    branch: boolean;
  };
}

export function cleanupWorktree(slug: string, opts: CleanupOptions = {}): CleanupResult {
  validateSlug(slug);
  const force = opts.force === true;
  const cwd = opts.cwd ?? process.cwd();
  const repoRoot = resolveRepoRoot(cwd);
  const branch = worktreeBranch(slug);
  const worktreeDir = worktreePath(repoRoot, slug);

  const result: CleanupResult = {
    slug,
    branch,
    path: worktreeDir,
    removed: { worktree: false, branch: false },
  };

  if (opts.base !== undefined) assertMergedInto(repoRoot, branch, opts.base);

  if (existsSync(worktreeDir)) {
    if (!force) {
      assertNothingToKeep(realpathSync(worktreeDir));
      assertCommitsHaveRef(worktreeDir);
    }
    const args = force
      ? ["worktree", "remove", "--force", worktreeDir]
      : ["worktree", "remove", worktreeDir];
    const r = runGit(args, repoRoot);
    if (r.status !== 0) {
      throw new CliError(
        ErrCode.CONFLICT,
        `git worktree remove failed: ${r.stderr.trim() || `exit ${r.status}`}`,
      );
    }
    result.removed.worktree = true;
  } else {
    // Clean up stale entry if git still tracks it.
    runGit(["worktree", "prune"], repoRoot);
  }

  if (branchExists(repoRoot, branch)) {
    const gone = result.removed.worktree ? "the worktree is removed, but " : "";
    // Again: a commit can come before the worktree goes.
    if (opts.base !== undefined) assertMergedInto(repoRoot, branch, opts.base, gone);
    const flag = force || opts.base !== undefined ? "-D" : "-d";
    const r = runGit(["-c", "advice.forceDeleteBranch=false", "branch", flag, branch], repoRoot);
    if (r.status !== 0) {
      throw new CliError(
        ErrCode.CONFLICT,
        `${gone}${branch} stays: ${r.stderr.trim() || `exit ${r.status}`}` +
          (flag === "-d" ? `. If another branch has its commits: \`yaco worktree cleanup ${slug} --base <branch>\`. --force deletes them` : ""),
      );
    }
    result.removed.branch = true;
  }

  return result;
}

function assertMergedInto(repoRoot: string, branch: string, base: string, prefix = ""): void {
  if (!branchExists(repoRoot, branch)) return;
  // An exact ref: `rev-parse` also takes expressions such as `<branch>^0`.
  if (runGit(["show-ref", "--verify", "--quiet", `refs/heads/${base}`], repoRoot).status !== 0) {
    throw new CliError(ErrCode.NOT_FOUND, `--base ${base} is not a local branch`);
  }
  const target = runGit(["symbolic-ref", "--quiet", `refs/heads/${base}`], repoRoot).stdout.trim();
  if (base === branch || target === `refs/heads/${branch}`) {
    throw new CliError(ErrCode.USAGE, `--base ${base} is the branch itself`);
  }
  const r = runGit(["merge-base", "--is-ancestor", `refs/heads/${branch}`, `refs/heads/${base}`], repoRoot);
  if (r.status !== 0) throw new CliError(ErrCode.CONFLICT, `${prefix}${branch} is not merged into ${base}`);
}

/** Names all the reasons, because `--force` goes past all of them. */
function assertNothingToKeep(worktreeDir: string): void {
  const reasons = [sessionReason, changesReason, localFilesReason].flatMap((find) => {
    try {
      return find(worktreeDir) ?? [];
    } catch (error) {
      return `cannot read its state: ${(error as Error).message}`;
    }
  });
  if (reasons.length === 0) return;
  throw new CliError(
    ErrCode.CONFLICT,
    `${worktreeDir} is kept: ${reasons.join("; ")}. End a session with \`yaco agent kill <name>\`, and move ` +
      "the files that you need. --force deletes all of this, and also the commits that are not merged",
  );
}

/** Commits on a detached HEAD go with the worktree, because no branch has them. */
function assertCommitsHaveRef(worktreeDir: string): void {
  const r = runGit(["rev-list", "--count", "HEAD", "--not", "--branches", "--tags", "--remotes"], worktreeDir);
  const count = Number(r.stdout);
  if (r.status === 0 && count > 0) {
    throw new CliError(
      ErrCode.CONFLICT,
      `${worktreeDir} has ${count} commits that are on no branch — make a branch there, or use --force to lose them`,
    );
  }
}
