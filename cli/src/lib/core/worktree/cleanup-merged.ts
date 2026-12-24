/** `yaco worktree cleanup --merged` — decide delete or keep for each linked
 *  worktree, and delete the ones that hold nothing that the base does not have.
 *
 *  "Merged" = the tip of `task/<slug>` is an ancestor of the local branch
 *  `base`. "Contained in some other branch" is not enough: two branches at one
 *  commit would each permit the deletion of the other.
 *
 *  Each doubt is a reason to keep. Nothing here calls `rm`: git removes the
 *  worktree without `--force`, and deletes the branch only at the checked tip.
 */

import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { isPathDescendantOrEqual } from "../agent/projection.ts";
import { readState, stateDir, statePath } from "../agent/session-state.ts";
import { CliError, ErrCode } from "../errors.ts";
import { PLAN_DIR } from "../paths/index.ts";
import { worktreeBranch, worktreePath } from "./convention.ts";
import { resolveRepoRoot, runGit } from "./git.ts";

export interface MergedRow {
  slug: string;
  branch: string;
  path: string;
  action: "delete" | "keep";
  reason: string;
  /** What was deleted. Present only on a run, for a row with action `delete`. */
  removed?: { worktree: boolean; branch: boolean };
  /** Why the deletion did not complete. */
  error?: string;
}

export interface CleanupMergedResult {
  base: string;
  worktrees: MergedRow[];
}

export interface CleanupMergedOptions {
  base?: string;
  /** Delete. Without it, the result is a preview. */
  run?: boolean;
  cwd?: string;
}

interface Entry {
  path: string;
  branch: string | null;
  locked: boolean;
  /** Another checkout is on the same branch. */
  shared: boolean;
}

interface Verdict {
  row: MergedRow;
  /** The tip that was checked. Empty when the row is kept. */
  tip: string;
}

export function cleanupMerged(opts: CleanupMergedOptions = {}): CleanupMergedResult {
  const base = opts.base ?? "main";
  const cwd = realpathSync(opts.cwd ?? process.cwd());
  const repoRoot = realpathSync(resolveRepoRoot(cwd));
  if (runGit(["show-ref", "--verify", "--quiet", `refs/heads/${base}`], repoRoot).status !== 0) {
    throw new CliError(ErrCode.NOT_FOUND, `base is not a local branch: ${base}`);
  }

  const judge = (entry: Entry): Verdict => evaluate(repoRoot, base, cwd, entry);
  const entries = listLinkedWorktrees(repoRoot);
  if (!opts.run) return { base, worktrees: entries.map((entry) => judge(entry).row) };

  // Judge each one immediately before its deletion, from a new read of git.
  const worktrees = entries.flatMap(({ path }) => {
    const entry = listLinkedWorktrees(repoRoot).find((candidate) => candidate.path === path);
    if (!entry) return [];
    const { row, tip } = judge(entry);
    return [row.action === "delete" ? remove(repoRoot, row, tip) : row];
  });
  return { base, worktrees };
}

/** Each worktree that git has registered, without the primary checkout. */
function listLinkedWorktrees(repoRoot: string): Entry[] {
  const blocks = gitOut(["worktree", "list", "--porcelain"], repoRoot)
    .split("\n\n")
    .filter((block) => block.trim());
  const branchLines = blocks.flatMap((block) => block.split("\n").filter((line) => line.startsWith("branch ")));
  return blocks
    .slice(1)
    .map((block) => {
      const lines = block.trim().split("\n");
      const value = (key: string): string | null =>
        lines.find((line) => line.startsWith(`${key} `))?.slice(key.length + 1) ?? null;
      const path = value("worktree");
      // A path with empty lines breaks the format. Stop before the first deletion.
      if (!path) throw new CliError(ErrCode.INVALID, "cannot read the output of `git worktree list`");
      return {
        path,
        branch: value("branch")?.replace(/^refs\/heads\//, "") ?? null,
        locked: lines.some((line) => line === "locked" || line.startsWith("locked ")),
        shared: branchLines.filter((line) => lines.includes(line)).length > 1,
      };
    });
}

function evaluate(repoRoot: string, base: string, cwd: string, entry: Entry): Verdict {
  const slug = basename(entry.path);
  const branch = worktreeBranch(slug);
  const verdict = (action: MergedRow["action"], reason: string, tip = ""): Verdict => ({
    row: { slug, branch: entry.branch ?? "(detached)", path: entry.path, action, reason },
    tip,
  });
  const keep = (reason: string): Verdict => verdict("keep", reason);

  if (entry.path !== worktreePath(repoRoot, slug)) return keep("not in the worktree folder of yaco");
  if (entry.branch !== branch) return keep(`not on the branch ${branch}`);
  if (branch === base) return keep("it is the base");
  if (entry.shared) return keep("its branch has another checkout");
  if (entry.locked) return keep("locked in git");
  if (!existsSync(entry.path)) return keep("its folder is missing");
  if (isPathDescendantOrEqual(cwd, entry.path)) return keep("the current directory is in it");

  try {
    if (realpathSync(entry.path) !== entry.path) return keep("its path goes through a symlink");

    const sessions = sessionsIn(entry.path);
    if (sessions.length > 0) return keep(`session ${sessions.join(", ")} works there`);

    // Explicit: `status.showUntrackedFiles=no` would hide the files of the user.
    const status = inspect(["status", "--porcelain", "--untracked-files=all"], entry.path);
    if (status) return keep("uncommitted or untracked files");
    // `git status` does not show edits in these files, and `git worktree remove` neither.
    const index = inspect(["ls-files", "-v", "-z"], entry.path).split("\0");
    if (index.some((file) => /^[a-zS]/.test(file))) return keep("skip-worktree or assume-unchanged files");

    const local = localFilesReason(entry.path);
    if (local) return keep(local);

    const tip = inspect(["rev-parse", "--verify", `refs/heads/${branch}`], repoRoot).trim();
    const ahead = Number(inspect(["rev-list", "--count", `refs/heads/${base}..${tip}`], repoRoot));
    if (ahead !== 0) return keep(`not merged into ${base} (${ahead} commits)`);

    // A new worktree is an ancestor of its base too, and its agent possibly did not start.
    const reflog = inspect(["reflog", "show", "--format=%H", `refs/heads/${branch}`], repoRoot).trim();
    if (!reflog) return keep("no reflog, so it can be a new worktree");
    if (reflog.split("\n").at(-1) === tip) return keep("no commits of its own");
    return verdict("delete", `merged into ${base}`, tip);
  } catch (error: unknown) {
    return keep(`cannot read its state: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The yaco sessions with their folder in `dir`, whatever their status: a
 *  crashed session needs its folder to resume. A state file that cannot be read
 *  could belong to any worktree, thus it throws, and all are kept. */
function sessionsIn(dir: string): string[] {
  let files: string[];
  try {
    files = readdirSync(stateDir());
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return files
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -".json".length))
    .filter((handle) => {
      const path = readState(handle)?.sessionPath;
      if (typeof path === "string" && path) {
        return isPathDescendantOrEqual(path, dir) || isPathDescendantOrEqual(physical(path), dir);
      }
      if (!lstatSync(statePath(handle), { throwIfNoEntry: false })) return false; // it ended during the read
      throw new CliError(ErrCode.INVALID, `cannot read the session state: ${statePath(handle)}`);
    })
    .sort();
}

/** Git deletes ignored files together with the worktree. These are worth a keep:
 *  a `.env*` file, a plan folder that is not the link to the shared one, and a
 *  repository of its own. Git lists that one as an entry with a slash at the end,
 *  and a bare one shows by its `HEAD` file. */
function localFilesReason(dir: string): string | null {
  const ignored = inspect(
    ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", ":(glob)**/.env*", ":(glob)**/HEAD", PLAN_DIR],
    dir,
  ).split("\0").filter(Boolean);

  const planIsFolder = lstatSync(join(dir, PLAN_DIR), { throwIfNoEntry: false })?.isDirectory() === true;
  if (planIsFolder && (
    ignored.some((file) => file.startsWith(`${PLAN_DIR}/`)) || !inspect(["ls-files", "--", PLAN_DIR], dir)
  )) return "has a local plan folder";
  if (ignored.some((file) => file.endsWith("/") || basename(file) === "HEAD")) return "has a git repository in an ignored folder";
  if (ignored.some((file) => file !== PLAN_DIR && !lstatSync(join(dir, file)).isSymbolicLink())) {
    return "has a local .env file";
  }
  return null;
}

function remove(repoRoot: string, row: MergedRow, tip: string): MergedRow {
  const removed = { worktree: false, branch: false };
  try {
    // No --force: git does its own check for changed files and for a lock.
    gitOut(["-c", "status.showUntrackedFiles=all", "worktree", "remove", row.path], repoRoot);
    removed.worktree = true;
    // Git refuses this if the branch is no longer at `tip`.
    gitOut(["update-ref", "-d", `refs/heads/${row.branch}`, tip], repoRoot);
    removed.branch = true;
    return { ...row, removed };
  } catch (error: unknown) {
    return { ...row, removed, error: error instanceof Error ? error.message : String(error) };
  }
}

/** The physical path. For a folder that is gone, that of its nearest parent that exists.
 *  `native` follows a link before the `..` after it; the default does not. */
function physical(path: string): string {
  const parent = dirname(path);
  if (existsSync(path) || parent === path) return realpathSync.native(path);
  return join(physical(parent), basename(path));
}

/** A read that a decision depends on. Git can warn that it could not look into a
 *  folder and still exit 0, thus a warning is a failure here. */
function inspect(args: string[], cwd: string): string {
  const r = runGit(args, cwd);
  if (r.status !== 0 || r.stderr.trim()) {
    throw new CliError(ErrCode.IO, r.stderr.trim() || `git ${args.join(" ")} failed (exit ${r.status})`);
  }
  return r.stdout;
}

function gitOut(args: string[], cwd: string): string {
  const r = runGit(args, cwd);
  if (r.status !== 0) {
    throw new CliError(ErrCode.IO, r.stderr.trim() || `git ${args.join(" ")} failed (exit ${r.status})`);
  }
  return r.stdout;
}
