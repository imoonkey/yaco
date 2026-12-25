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

/** Without `--path-format=absolute`: git before 2.31 prints that flag as a part of the output. */
function commonDir(cwd: string): GitResult {
  const r = runGit(["rev-parse", "--git-common-dir"], cwd);
  return { ...r, stdout: resolvePath(cwd, r.stdout.trim()) };
}

function assertInRepo(r: GitResult, cwd: string): void {
  if (r.status === 0) return;
  throw new CliError(ErrCode.ENV, `not in a git repository (cwd=${cwd}): ${r.stderr.trim() || "git rev-parse failed"}`);
}

/** The checkout that `cwd` is in, also a linked worktree. */
export function checkoutRoot(cwd: string): string {
  const r = runGit(["rev-parse", "--show-toplevel"], cwd);
  assertInRepo(r, cwd);
  return r.stdout.trim();
}

/** The primary checkout, also from a linked worktree: the folder of the main `.git`. A `.git`
 * file can also name a folder beside it (`proj/.git` → `proj/.bare`); the root is then the
 * folder of that file. */
export function resolveRepoRoot(cwd: string = process.cwd()): string {
  const r = commonDir(cwd);
  assertInRepo(r, cwd);
  const parent = dirname(r.stdout);
  if (basename(r.stdout) === ".git") return parent;
  if (!existsSync(join(parent, ".git"))) return r.stdout;
  const fromParent = commonDir(parent);
  return fromParent.status === 0 && fromParent.stdout === r.stdout ? parent : r.stdout;
}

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

export function hasRef(repoRoot: string, ref: string): boolean {
  return runGit(["show-ref", "--verify", "--quiet", ref], repoRoot).status === 0;
}

/** `git init` still makes `master` unless its config says another name. */
export function defaultBase(repoRoot: string): string {
  const isOld = hasRef(repoRoot, "refs/heads/master") && !hasRef(repoRoot, "refs/heads/main") && !hasRef(repoRoot, "refs/remotes/origin/main");
  return isOld ? "master" : "main";
}

/** For a short name git takes a tag before the branch, and does not look at `origin`. */
export function baseRef(repoRoot: string, base: string): string {
  if (base === "HEAD") return base; // A clone has `origin/HEAD`, its default branch.
  return [`refs/heads/${base}`, `refs/remotes/origin/${base}`].find((ref) => hasRef(repoRoot, ref)) ?? base;
}

/** An exact ref: `rev-parse` also takes a tag, `HEAD` and expressions such as `<branch>^0`. */
export function assertLocalBase(repoRoot: string, base: string): void {
  if (hasRef(repoRoot, `refs/heads/${base}`)) return;
  const name = base.replace(/^origin\//, "");
  const hint = hasRef(repoRoot, `refs/heads/${name}`)
    ? `name it with \`--base ${name}\``
    : name !== "HEAD" && hasRef(repoRoot, `refs/remotes/origin/${name}`)
      ? `only origin has it: \`${localBranchCommand(name)}\` makes it, or name another branch with --base`
      : "name one with --base";
  throw new CliError(ErrCode.NOT_FOUND, `the base "${base}" is not a local branch: ${hint}`);
}

export const localBranchCommand = (base: string): string => `git branch ${base} origin/${base}`;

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

export function worktreeGitDir(worktreeDir: string): string {
  const r = runGit(["rev-parse", "--absolute-git-dir"], worktreeDir);
  if (r.status !== 0) {
    throw new CliError(ErrCode.IO, `could not find the git folder of ${worktreeDir}: ${r.stderr.trim()}`);
  }
  return r.stdout.trim();
}

export function isWorktreeRegistered(repoRoot: string, dir: string): boolean {
  const r = runGit(["worktree", "list", "--porcelain"], repoRoot);
  if (r.status !== 0) return false;
  return r.stdout
    .split("\n")
    .some((line) => line === `worktree ${dir}`);
}

/** `--git-path`, because the file of a linked worktree is in the common folder. False when the
 * line was there already. */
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
