/** -> See: `doc/main/cli/worktree.md` */

import { spawnSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

import { CliError, ErrCode } from "../errors.ts";
import { PLAN_DIR, WORKTREES_DIR } from "../paths/index.ts";
import { isPidAlive } from "../task/lock.ts";
import { rememberBase } from "./base.ts";
import {
  baseRef,
  branchExists,
  defaultBase,
  ensureExcluded,
  isWorktreeRegistered,
  resolveRepoRoot,
  runGit,
  worktreeGitDir,
} from "./git.ts";
import { validateSlug } from "./slug.ts";
import { worktreeBranch, worktreePath } from "./convention.ts";

export interface CreateOptions {
  base?: string;
  cwd?: string;
}

export interface CreateResult {
  slug: string;
  branch: string;
  path: string;
  base: string;
  reused: boolean;
  /** The branch was there before, with its commits. */
  hadBranch: boolean;
  /** Only `origin` has the base, so a merge or a cleanup needs a local one first. */
  remoteBase: boolean;
}

export function createWorktree(slug: string, opts: CreateOptions = {}): CreateResult {
  validateSlug(slug);
  const cwd = opts.cwd ?? process.cwd();
  const repoRoot = resolveRepoRoot(cwd);
  const base = opts.base ?? defaultBase(repoRoot);
  const start = baseRef(repoRoot, base);
  const remoteBase = start.startsWith("refs/remotes/");
  const branch = worktreeBranch(slug);
  const worktreeDir = worktreePath(repoRoot, slug);
  assertPhysicallyContained(repoRoot, worktreeDir, "worktree path");
  ensureExcluded(repoRoot, `/${WORKTREES_DIR}/`);

  const keepBase = (): void => {
    if (start.startsWith("refs/")) rememberBase(worktreeDir, base);
  };

  if (existsSync(worktreeDir)) {
    const resolvedDir = realpathSync(worktreeDir);
    if (isWorktreeRegistered(repoRoot, resolvedDir)) {
      if (opts.base !== undefined) keepBase();
      if (provisionStopped(worktreeDir)) provision(repoRoot, worktreeDir);
      else provisionPlanStore(repoRoot, worktreeDir);
      return { slug, branch, path: worktreeDir, base, reused: true, hadBranch: true, remoteBase };
    }
    throw new CliError(
      ErrCode.CONFLICT,
      `worktree path exists but is not registered with git: ${worktreeDir}`,
    );
  }

  const hadBranch = branchExists(repoRoot, branch);
  if (!hadBranch && !branchExists(repoRoot, start)) {
    throw new CliError(
      ErrCode.NOT_FOUND,
      `the base "${base}" has no commit in ${repoRoot} — make a first commit, or name another branch with --base`,
    );
  }

  mkdirSync(dirname(worktreeDir), { recursive: true });

  // Else git makes a base at `origin` the upstream, and a push would go there.
  const args = hadBranch
    ? ["worktree", "add", worktreeDir, branch]
    : ["worktree", "add", "--no-track", worktreeDir, "-b", branch, start];
  const r = runGit(args, repoRoot);
  if (r.status !== 0) {
    // A git hook can fail after git made the worktree. With a marker, the worktree
    // is of another create that was faster.
    if (
      existsSync(worktreeDir) &&
      isWorktreeRegistered(repoRoot, realpathSync(worktreeDir)) &&
      !existsSync(provisionMarker(worktreeDir))
    ) {
      markProvisioning(worktreeDir);
      if (!hadBranch || opts.base !== undefined) keepBase();
    }
    throw new CliError(
      ErrCode.IO,
      `git worktree add failed: ${r.stderr.trim() || r.stdout.trim() || `exit ${r.status}`}`,
    );
  }

  // A branch that was there before can have begun at another one.
  if (!hadBranch || opts.base !== undefined) keepBase();
  provision(repoRoot, worktreeDir);

  return { slug, branch, path: worktreeDir, base, reused: false, hadBranch, remoteBase };
}

function provisionPlanStore(repoRoot: string, worktreeDir: string): void {
  const target = join(repoRoot, PLAN_DIR);
  if (!existsSync(join(target, ".git"))) return;

  const location = join(worktreeDir, PLAN_DIR);
  assertPhysicallyContained(worktreeDir, dirname(location), "plan link parent");

  let existing: ReturnType<typeof lstatSync> | undefined;
  try {
    existing = lstatSync(location);
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  if (existing) {
    if (!existing.isSymbolicLink()) {
      throw new CliError(
        ErrCode.CONFLICT,
        `plan location already exists and is not a symlink: ${location}`,
      );
    }
    if (physicalPath(location) !== realpathSync(target)) {
      throw new CliError(
        ErrCode.CONFLICT,
        `stale plan link at ${location}: points to ${readlinkSync(location)}, expected ${target}`,
      );
    }
  }

  // No trailing slash: a directory-only `/.yaco/plan/` would not match the link.
  ensureExcluded(repoRoot, `/${PLAN_DIR}`);
  if (existing) return;
  // Relative to the physical parent: a branch can have a link at `.yaco`, and the target would then
  // be wrong.
  mkdirSync(dirname(location), { recursive: true });
  symlinkSync(relative(realpathSync(dirname(location)), realpathSync(target)), location, "dir");
}

function physicalPath(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/** A link in an existing part of the path must not lead out of `owner`. Call it before a deletion
 * and before a new folder. */
function assertPhysicallyContained(owner: string, candidate: string, label: string): void {
  const physicalOwner = realpathSync(owner);
  let ancestor = candidate;
  while (!existsSync(ancestor)) {
    const parent = dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  const physicalAncestor = realpathSync(ancestor);
  const fromOwner = relative(physicalOwner, physicalAncestor);
  if (fromOwner === ".." || fromOwner.startsWith(`..${sep}`) || isAbsolute(fromOwner)) {
    throw new CliError(
      ErrCode.CONFLICT,
      `${label} escapes its owner through a symlink: ${candidate} resolves under ${physicalAncestor}, outside ${physicalOwner}`,
    );
  }
}

function provision(repoRoot: string, worktreeDir: string): void {
  markProvisioning(worktreeDir);
  provisionPlanStore(repoRoot, worktreeDir);
  runProvisionHook(repoRoot, worktreeDir);
  rmSync(provisionMarker(worktreeDir), { force: true });
}

function markProvisioning(worktreeDir: string): void {
  writeFileSync(provisionMarker(worktreeDir), String(process.pid));
}

function provisionStopped(worktreeDir: string): boolean {
  const marker = provisionMarker(worktreeDir);
  return existsSync(marker) && isPidAlive(Number(readFileSync(marker, "utf-8"))) === false;
}

const provisionMarker = (worktreeDir: string): string => join(worktreeGitDir(worktreeDir), "yaco-provision-pending");

/** -> See: `doc/main/cli/worktree.md` */
function runProvisionHook(repoRoot: string, worktreeDir: string): void {
  const provision = join(repoRoot, "scripts", "worktree-provision.sh");
  if (!existsSync(provision)) return;
  try {
    accessSync(provision, constants.X_OK);
  } catch {
    return;
  }
  const r = spawnSync(provision, [worktreeDir], {
    cwd: worktreeDir,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (r.status !== 0) {
    throw new CliError(
      ErrCode.IO,
      `worktree-provision.sh failed (exit ${r.status}): ${(r.stderr ?? "").trim() || (r.stdout ?? "").trim() || "no output"}`,
    );
  }
}
