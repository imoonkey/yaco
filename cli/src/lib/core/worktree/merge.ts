/** -> See: `doc/main/cli/worktree.md` */

import { existsSync } from "node:fs";

import { CliError, ErrCode } from "../errors.ts";
import { defaultBase, isDirty, resolveRepoRoot, runGit } from "./git.ts";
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
}

export interface MergePRResult {
  mode: "pr";
  slug: string;
  branch: string;
  base: string;
  url: string;
}

export type MergeResult = MergeLocalResult | MergePRResult;

export function mergeWorktree(slug: string, opts: MergeOptions = {}): MergeResult {
  validateSlug(slug);
  const mode: MergeMode = opts.mode ?? "pr";
  const cwd = opts.cwd ?? process.cwd();
  const repoRoot = resolveRepoRoot(cwd);
  const base = opts.base ?? defaultBase(repoRoot);
  const branch = worktreeBranch(slug);
  const worktreeDir = worktreePath(repoRoot, slug);

  if (!existsSync(worktreeDir)) {
    throw new CliError(ErrCode.NOT_FOUND, `worktree not found: ${worktreeDir}`);
  }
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
    return { mode: "pr", slug, branch, base, url: createPullRequest({ cwd: worktreeDir, base, branch }) };
  }

  // An exact ref: `rev-parse` also takes a tag and `HEAD`.
  if (runGit(["show-ref", "--verify", "--quiet", `refs/heads/${base}`], repoRoot).status !== 0) {
    throw new CliError(ErrCode.NOT_FOUND, `--base ${base} is not a local branch`);
  }
  if (isDirty(repoRoot)) {
    throw new CliError(
      ErrCode.CONFLICT,
      `primary checkout has uncommitted changes — commit or stash first`,
    );
  }
  const rebase = runGit(["rebase", base], worktreeDir);
  if (rebase.status !== 0) {
    runGit(["rebase", "--abort"], worktreeDir);
    throw new CliError(
      ErrCode.CONFLICT,
      `rebase of ${branch} onto ${base} failed (conflicts? aborted): ${rebase.stderr.trim() || rebase.stdout.trim() || `exit ${rebase.status}`}`,
    );
  }
  const co = runGit(["checkout", base], repoRoot);
  if (co.status !== 0) {
    throw new CliError(
      ErrCode.IO,
      `git checkout ${base} failed: ${co.stderr.trim() || `exit ${co.status}`}`,
    );
  }
  const m = runGit(["merge", "--ff-only", branch], repoRoot);
  if (m.status !== 0) {
    throw new CliError(
      ErrCode.CONFLICT,
      `fast-forward merge of ${branch} into ${base} failed: ${m.stderr.trim() || `exit ${m.status}`}`,
    );
  }
  return { mode: "local", slug, branch, base, merged: true };
}
