/** -> See: `doc/main/cli/worktree.md` */

import { existsSync, realpathSync } from "node:fs";

import { CliError, ErrCode } from "../errors.ts";
import { rememberedBase } from "./base.ts";
import { assertLocalBase, branchExists, defaultBase, hasRef, resolveRepoRoot, runGit } from "./git.ts";
import { listCheckouts, type Checkout } from "./checkouts.ts";
import { changesReason, localFilesReason, sessionReason } from "./keep-reasons.ts";
import { validateSlug } from "./slug.ts";
import { worktreeBranch, worktreePath } from "./convention.ts";

export interface CleanupOptions {
  force?: boolean;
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

  const began = rememberedBase(worktreeDir);
  // A milestone that is merged and deleted went into the default branch.
  const base = opts.base ?? (began && hasRef(repoRoot, `refs/heads/${began}`) ? began : defaultBase(repoRoot));
  const tipOf = (): string => runGit(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], repoRoot).stdout.trim();
  const tip = tipOf();
  const assertMerged = (now: string, prefix = ""): void => {
    if (force) return;
    try {
      assertMergedInto(repoRoot, branch, base, now, prefix, now === tip);
    } catch (error) {
      if (opts.base !== undefined || !(error instanceof CliError) || error.code !== ErrCode.CONFLICT) throw error;
      throw new CliError(error.code, `${error.message}. If a pull request merged it, update ${base} first (\`git pull\` in its checkout); ` +
        `if another branch has its commits, use --base <branch>. --force deletes the branch with its commits: a squash merge needs it when ${base} changed the same files later`);
    }
  };

  const own = existsSync(worktreeDir) ? realpathSync(worktreeDir) : worktreeDir;
  const checkouts = listCheckouts(repoRoot, branch);
  // First: the message names all that --force deletes.
  if (!force) {
    if (existsSync(own)) assertNothingToKeep(own);
    assertCommitsHaveRef(repoRoot, checkouts.find(({ path }) => path === own));
  }
  assertMerged(tip);
  dropOtherCheckouts(repoRoot, branch, checkouts, own);

  if (existsSync(worktreeDir)) {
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
  }

  if (branchExists(repoRoot, branch)) {
    const gone = result.removed.worktree ? "the worktree is removed, but " : "";
    // Again: a commit can come before the worktree goes.
    const now = tipOf();
    assertMerged(now, gone);
    // Not `branch -D`: with the commit that was checked, git refuses when a new one came.
    const r = runGit(["update-ref", "--no-deref", "-d", `refs/heads/${branch}`, now], repoRoot);
    if (r.status !== 0) {
      throw new CliError(ErrCode.CONFLICT, `${gone}${branch} stays: ${r.stderr.trim() || `exit ${r.status}`}`);
    }
    result.removed.branch = true;
    runGit(["config", "--remove-section", `branch.${branch}`], repoRoot); // Its upstream, if it has one.
  }

  return result;
}

function assertMergedInto(repoRoot: string, branch: string, base: string, tip: string, prefix: string, isSquashFine: boolean): void {
  if (!branchExists(repoRoot, branch)) return;
  assertLocalBase(repoRoot, base);
  const target = runGit(["symbolic-ref", "--quiet", `refs/heads/${base}`], repoRoot).stdout.trim();
  if (base === branch || target === `refs/heads/${branch}`) {
    throw new CliError(ErrCode.USAGE, `--base ${base} is the branch itself`);
  }
  const r = runGit(["merge-base", "--is-ancestor", tip, `refs/heads/${base}`], repoRoot);
  if (r.status !== 0 && !(isSquashFine && hasAllChanges(repoRoot, base, tip))) {
    throw new CliError(ErrCode.CONFLICT, `${prefix}${branch} is not merged into ${base}`);
  }
}

/** After a squash or rebase merge on GitHub: each file that the branch changed is in the base as the
 * branch has it. Not `git merge-tree`: a merge driver can drop a change without a word. */
function hasAllChanges(repoRoot: string, base: string, tip: string): boolean {
  const baseRef = `refs/heads/${base}`;
  const began = runGit(["merge-base", "--all", baseRef, tip], repoRoot).stdout.trim();
  if (!began || began.includes("\n")) return false;
  const changed = (from: string): string[] | null => {
    const r = runGit(["diff-tree", "-r", "-z", "--name-only", "--no-renames", from, tip], repoRoot);
    return r.status === 0 ? r.stdout.split("\0").filter(Boolean) : null;
  };
  const own = changed(began);
  const missing = changed(baseRef);
  if (!own?.length || !missing) return false;
  const isMissing = new Set(missing);
  return !own.some((file) => isMissing.has(file));
}

/** Git deletes no branch with another checkout, also with `-D`. The entry of a folder that is gone counts
 * too. No `prune`: the entry of another worktree can be the only place of its commits. */
function dropOtherCheckouts(repoRoot: string, branch: string, entries: Checkout[], own: string): void {
  const live = entries.find(({ path, isOnBranch, isGone }) => isOnBranch && !isGone && path !== own);
  if (live) throw new CliError(ErrCode.CONFLICT, `${branch} is also checked out in ${live.path}`);
  for (const { path } of entries.filter(({ path, isOnBranch, isGone }) => isGone && (isOnBranch || path === own))) {
    const r = runGit(["worktree", "remove", path], repoRoot);
    if (r.status !== 0) throw new CliError(ErrCode.CONFLICT, `${branch} stays: git cannot remove its worktree ${path}: ${r.stderr.trim()}`);
  }
}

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

/** Commits on a detached HEAD go with the worktree, because no branch has them. When its folder is
 * gone, its entry in git is their only place. */
function assertCommitsHaveRef(repoRoot: string, own: Checkout | undefined): void {
  if (!own || /^0*$/.test(own.head)) return; // No commit yet, or its branch is gone.
  const r = runGit(["rev-list", "--count", own.head, "--not", "--branches", "--tags", "--remotes"], repoRoot);
  if (r.status === 0 && Number(r.stdout) === 0) return;
  throw new CliError(
    ErrCode.CONFLICT,
    r.status === 0
      ? `${own.path} has ${Number(r.stdout)} commits that are on no branch — keep them with \`git branch <name> ${own.head}\`, or use --force to lose them`
      : `cannot read the commits of ${own.path}: ${r.stderr.trim()}. --force deletes them`,
  );
}
