/** -> See: `doc/main/cli/worktree.md` */

import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";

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
  // Full names: a tag can have the name of a branch.
  const [baseRef, branchRef] = [`refs/heads/${base}`, `refs/heads/${branch}`];
  assertIgnoredFilesStay(repoRoot, addedFiles(repoRoot, baseRef));
  if (runGit(["merge-base", "--is-ancestor", baseRef, "HEAD"], worktreeDir).status !== 0) {
    rebaseOnto(worktreeDir, branch, base, baseRef);
  }
  assertIgnoredFilesStay(repoRoot, addedFiles(repoRoot, branchRef));
  const co = runGit(["checkout", base], repoRoot);
  if (co.status !== 0) {
    throw new CliError(
      ErrCode.IO,
      `git checkout ${base} failed: ${co.stderr.trim() || `exit ${co.status}`}`,
    );
  }
  const m = runGit(["merge", "--ff-only", branchRef], repoRoot);
  if (m.status !== 0) {
    throw new CliError(
      ErrCode.CONFLICT,
      `fast-forward merge of ${branch} into ${base} failed: ${m.stderr.trim() || `exit ${m.status}`}`,
    );
  }
  return { mode: "local", slug, branch, base, merged: true };
}

function rebaseOnto(worktreeDir: string, branch: string, base: string, baseRef: string): void {
  // The rebase writes each commit, so also a file that a later one deletes.
  assertIgnoredFilesStay(worktreeDir, [
    ...addedFiles(worktreeDir, baseRef),
    ...read(["log", "--format=", "--name-only", "--no-renames", "--diff-filter=d", "-z", `${baseRef}..HEAD`, "--"], worktreeDir),
  ]);
  const rebase = runGit(["rebase", baseRef], worktreeDir);
  if (rebase.status === 0) return;
  runGit(["rebase", "--abort"], worktreeDir);
  throw new CliError(
    ErrCode.CONFLICT,
    `rebase of ${branch} onto ${base} failed (conflicts? aborted): ${rebase.stderr.trim() || rebase.stdout.trim() || `exit ${rebase.status}`}`,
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
