/** Thin spawn-based git wrapper for the worktree area.
 *
 *  All commands go through spawnSync with an explicit argv array — no shell
 *  interpolation, no command-string injection surface. Repo root is resolved
 *  from the `--git-common-dir` so callers inside a linked worktree still
 *  target the primary checkout. Each invocation must live in a single repo;
 *  cross-repo concerns are the caller's job.
 */

import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, dirname, join, resolve as resolvePath } from "node:path";

import { ensureLine } from "../ensure-line.ts";
import { CliError, ErrCode } from "../errors.ts";
import { plantedRepositoryError } from "./planted-repository.ts";

export interface GitResult {
  stdout: string;
  stderr: string;
  status: number;
}

/** `safe.bareRepository` is the check of git itself for what `plantedRepositoryError` finds. */
function gitEnv(): NodeJS.ProcessEnv {
  const n = Number(process.env.GIT_CONFIG_COUNT ?? 0);
  return {
    ...process.env,
    GIT_CONFIG_COUNT: String(n + 1),
    [`GIT_CONFIG_KEY_${n}`]: "safe.bareRepository",
    [`GIT_CONFIG_VALUE_${n}`]: "explicit",
  };
}

export function runGit(args: string[], cwd: string = process.cwd()): GitResult {
  const planted = plantedRepositoryError(cwd);
  if (planted) return { stdout: "", stderr: planted, status: 128 };
  const r: SpawnSyncReturns<string> = spawnSync("git", args, {
    encoding: "utf-8",
    cwd,
    env: gitEnv(),
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  // Too much output gives an error, a part of stdout, and at times status 0.
  if ((r.error as NodeJS.ErrnoException | undefined)?.code === "ENOBUFS") return { stdout: "", stderr: r.error!.message, status: -1 };
  return {
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
    status: typeof r.status === "number" ? r.status : -1,
  };
}

/** The common git directory of the repository that git finds from `cwd`.
 *
 *  Note: deliberately does NOT pass `--path-format=absolute` (git ≥ 2.31).
 *  That flag is unsupported on git ≤ 2.30 (e.g. Apple's bundled git 2.25 on
 *  macOS), where it gets echoed verbatim into stdout — silently corrupting
 *  the resolved path. Instead, accept git's default (relative to cwd) and
 *  resolve to absolute ourselves. */
function commonDir(cwd: string): GitResult {
  const r = runGit(["rev-parse", "--git-common-dir"], cwd);
  return { ...r, stdout: resolvePath(cwd, r.stdout.trim()) };
}

/** Resolve the primary checkout root from any cwd (primary or linked worktree):
 *  the folder of the main `.git`. A `.git` file can also name a folder beside it
 *  (`proj/.git` → `proj/.bare`); the root is then the folder of that file. */
export function resolveRepoRoot(cwd: string = process.cwd()): string {
  const r = commonDir(cwd);
  if (r.status !== 0) {
    throw new CliError(
      ErrCode.ENV,
      `not in a git repository (cwd=${cwd}): ${r.stderr.trim() || "git rev-parse failed"}`,
    );
  }
  const parent = dirname(r.stdout);
  if (basename(r.stdout) === ".git") return parent;
  if (!existsSync(join(parent, ".git"))) return r.stdout;
  const fromParent = commonDir(parent);
  return fromParent.status === 0 && fromParent.stdout === r.stdout ? parent : r.stdout;
}

/** Resolve the merge-base of two refs — `git merge-base <head> <base>`.
 *  Thin wrapper over runGit; throws IO when git can't compute one (e.g. an
 *  unknown ref, or two histories with no common ancestor). Returned sha is the
 *  diff baseline the gate computes its floor against (design.md §6.1). */
export function getMergeBase(repoRoot: string, head: string, base: string): string {
  const r = runGit(["merge-base", head, base], repoRoot);
  if (r.status !== 0) {
    throw new CliError(
      ErrCode.IO,
      `git merge-base ${head} ${base} failed: ${r.stderr.trim() || `exit ${r.status}`}`,
    );
  }
  return r.stdout.trim();
}

export function branchExists(repoRoot: string, branch: string): boolean {
  const r = runGit(["rev-parse", "--verify", "--quiet", branch], repoRoot);
  return r.status === 0;
}

export function isDirty(cwd: string): boolean {
  const r = runGit(["status", "--porcelain"], cwd);
  if (r.status !== 0) {
    throw new CliError(
      ErrCode.IO,
      `git status failed in ${cwd}: ${r.stderr.trim()}`,
    );
  }
  return r.stdout.trim().length > 0;
}

/** Is the directory `dir` registered as a worktree for the given repoRoot?
 *  Compares against the absolute paths emitted by `git worktree list --porcelain`. */
export function isWorktreeRegistered(repoRoot: string, dir: string): boolean {
  const r = runGit(["worktree", "list", "--porcelain"], repoRoot);
  if (r.status !== 0) return false;
  return r.stdout
    .split("\n")
    .some((line) => line === `worktree ${dir}`);
}

/** Ensure `entry` is a line in the host's shared `info/exclude`. Resolved via
 *  `git rev-parse --git-path` because a linked worktree redirects it to the
 *  common dir. Returns whether it appended (false ⇒ already present). */
export function ensureExcluded(repoRoot: string, entry: string): boolean {
  const r = runGit(["rev-parse", "--git-path", "info/exclude"], repoRoot);
  if (r.status !== 0) {
    throw new CliError(
      ErrCode.IO,
      `could not resolve info/exclude: ${r.stderr.trim() || "git rev-parse failed"}`,
    );
  }
  return ensureLine(resolvePath(repoRoot, r.stdout.trim()), entry);
}
