/** -> See: `doc/main/cli/worktree.md` */

import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";

import { CliError, ErrCode } from "../errors.ts";
import { rememberedBase } from "./base.ts";
import { assertLocalBase, defaultBase, isDirty, resolveRepoRoot, runGit } from "./git.ts";
import { listCheckouts } from "./checkouts.ts";
import { createPullRequest } from "./pr.ts";
import { validateSlug } from "./slug.ts";
import { worktreeBranch, worktreePath } from "./convention.ts";

export type MergeMode = "pr" | "local";

export interface MergeOptions {
  mode?: MergeMode;
  base?: string;
  cwd?: string;
}

export interface MergeLocalResult {
  mode: "local";
  slug: string;
  branch: string;
  base: string;
  merged: true;
  /** 0: the base had all commits of the branch. */
  commits: number;
  /** The branch that the primary checkout was on, when the merge had to leave it. */
  switchedFrom?: string;
}

export interface MergePRResult {
  mode: "pr";
  slug: string;
  branch: string;
  base: string;
  url: string;
  /** The pull request was open already, and got the new commits. */
  existed: boolean;
}

export type MergeResult = MergeLocalResult | MergePRResult;

export function mergeWorktree(slug: string, opts: MergeOptions = {}): MergeResult {
  validateSlug(slug);
  const mode: MergeMode = opts.mode ?? "pr";
  const cwd = opts.cwd ?? process.cwd();
  const repoRoot = resolveRepoRoot(cwd);
  const branch = worktreeBranch(slug);
  const worktreeDir = worktreePath(repoRoot, slug);

  if (!existsSync(worktreeDir)) {
    throw new CliError(ErrCode.NOT_FOUND, `worktree not found: ${worktreeDir}`);
  }
  const base = opts.base ?? rememberedBase(worktreeDir) ?? defaultBase(repoRoot);
  // During a rebase HEAD is on no branch either.
  if (runGit(["symbolic-ref", "--quiet", "HEAD"], worktreeDir).stdout.trim() !== `refs/heads/${branch}`) {
    throw new CliError(
      ErrCode.CONFLICT,
      `${worktreeDir} is not on ${branch}, so its last commits would not be merged — end a rebase there, or check out ${branch}`,
    );
  }
  if (isDirty(worktreeDir)) {
    throw new CliError(
      ErrCode.CONFLICT,
      `worktree '${slug}' has uncommitted changes — commit or stash first`,
    );
  }

  if (mode === "pr") {
    const push = runGit(["push", "-u", "origin", branch], worktreeDir);
    if (push.status !== 0) {
      throw new CliError(
        ErrCode.IO,
        `git push -u origin ${branch} failed: ${push.stderr.trim() || `exit ${push.status}`}`,
      );
    }
    return { mode: "pr", slug, branch, base, ...createPullRequest({ cwd: worktreeDir, base, branch }) };
  }

  assertLocalBase(repoRoot, base);
  const target = checkoutOf(repoRoot, base) ?? repoRoot;
  if (isDirty(target)) {
    throw new CliError(
      ErrCode.CONFLICT,
      `${target === repoRoot ? "primary checkout" : target} has uncommitted changes — commit or stash first`,
    );
  }
  // Full names: a tag can have the name of a branch.
  const [baseRef, branchRef] = [`refs/heads/${base}`, `refs/heads/${branch}`];
  assertIgnoredFilesStay(target, addedFiles(target, baseRef));
  if (runGit(["merge-base", "--is-ancestor", baseRef, "HEAD"], worktreeDir).status !== 0) {
    rebaseOnto(worktreeDir, branch, base, baseRef);
  }
  assertIgnoredFilesStay(target, addedFiles(target, branchRef));
  const commits = Number(runGit(["rev-list", "--count", `${baseRef}..${branchRef}`], target).stdout);
  const before = runGit(["symbolic-ref", "--quiet", "--short", "HEAD"], target).stdout.trim() || "a detached HEAD";
  const co = runGit(["checkout", base], target);
  if (co.status !== 0) {
    throw new CliError(
      ErrCode.IO,
      `git checkout ${base} failed: ${co.stderr.trim() || `exit ${co.status}`}`,
    );
  }
  const m = runGit(["merge", "--ff-only", branchRef], target);
  if (m.status !== 0) {
    throw new CliError(
      ErrCode.CONFLICT,
      `fast-forward merge of ${branch} into ${base} failed: ${m.stderr.trim() || `exit ${m.status}`}`,
    );
  }
  return { mode: "local", slug, branch, base, merged: true, commits, ...(before !== base && { switchedFrom: before }) };
}

/** Git takes a branch in one checkout only. */
function checkoutOf(repoRoot: string, base: string): string | undefined {
  return listCheckouts(repoRoot, base).find(({ isOnBranch, isGone }) => isOnBranch && !isGone)?.path;
}

function rebaseOnto(worktreeDir: string, branch: string, base: string, baseRef: string): void {
  // The rebase writes each commit, so also a file that a later one deletes.
  assertIgnoredFilesStay(worktreeDir, [
    ...addedFiles(worktreeDir, baseRef),
    ...read(["log", "--format=", "--name-only", "--no-renames", "--diff-filter=d", "-z", `${baseRef}..HEAD`, "--"], worktreeDir),
  ]);
  const rebase = runGit(["rebase", baseRef], worktreeDir);
  if (rebase.status === 0) return;
  const files = read(["diff", "--name-only", "--diff-filter=U", "-z"], worktreeDir);
  runGit(["rebase", "--abort"], worktreeDir);
  if (files.length > 0) {
    throw new CliError(
      ErrCode.CONFLICT,
      `${branch} conflicts with ${base} in ${files.join(", ")}. Nothing is merged or changed. ` +
        `Run \`git rebase ${base}\` in ${worktreeDir}, solve the conflict there, and merge again`,
    );
  }
  throw new CliError(
    ErrCode.CONFLICT,
    `rebase of ${branch} onto ${base} failed (aborted): ${rebase.stderr.trim() || rebase.stdout.trim() || `exit ${rebase.status}`}`,
  );
}

/** Git writes over an ignored file without a word, and `rebase` has no option against it. */
function assertIgnoredFilesStay(checkout: string, written: string[]): void {
  const taken = written.flatMap((file) => blockerOf(checkout, file) ?? []);
  if (taken.length === 0) return;
  // Not the tracked ones: a folder that becomes a file, or `a` → `A` on a disk that ignores the case.
  const lost = read(["ls-files", "--others", "-z", "--", ...new Set(taken.map((path) => `:(literal)${path}`))], checkout);
  if (lost.length === 0) return;
  throw new CliError(
    ErrCode.CONFLICT,
    `the merge would write over files that git ignores in ${checkout}: ${lost.join(", ")} — move them first`,
  );
}

const addedFiles = (checkout: string, ref: string): string[] =>
  read(["diff", "--name-only", "--no-renames", "--diff-filter=A", "-z", "HEAD", ref, "--"], checkout);

function read(args: string[], cwd: string): string[] {
  const r = runGit(args, cwd);
  if (r.status !== 0) throw new CliError(ErrCode.IO, `git ${args[0]} failed in ${cwd}: ${r.stderr.trim()}`);
  return r.stdout.split("\0").filter(Boolean);
}

/** What is at the path of `file`, or what is there in place of one of its folders. */
function blockerOf(checkout: string, file: string): string | null {
  const parts = file.split("/");
  for (let depth = 1; depth <= parts.length; depth++) {
    const path = parts.slice(0, depth).join("/");
    const stats = lstatSync(join(checkout, path), { throwIfNoEntry: false });
    if (!stats) return null;
    if (depth === parts.length || !stats.isDirectory()) return path;
  }
  return null;
}
