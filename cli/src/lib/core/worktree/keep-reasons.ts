/** What a worktree holds that its removal would destroy. Git itself does not look at
 *  all of it. Both forms of `yaco worktree cleanup` keep the worktree for these reasons. */

import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { isPathDescendantOrEqual } from "../agent/projection.ts";
import { readState, stateDir, statePath } from "../agent/session-state.ts";
import { CliError, ErrCode } from "../errors.ts";
import { PLAN_DIR } from "../paths/index.ts";
import { runGit } from "./git.ts";

/** `dir` is a physical path. */
export function sessionReason(dir: string): string | null {
  const sessions = sessionsIn(dir);
  return sessions.length > 0 ? `session ${sessions.join(", ")} works there` : null;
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

export function changesReason(dir: string): string | null {
  // Explicit: `status.showUntrackedFiles=no` would hide the files of the user.
  if (inspect(["status", "--porcelain", "--untracked-files=all"], dir)) return "uncommitted or untracked files";
  // `git status` does not show edits in these files, and `git worktree remove` neither.
  const index = inspect(["ls-files", "-v", "-z"], dir).split("\0");
  return index.some((file) => /^[a-zS]/.test(file)) ? "skip-worktree or assume-unchanged files" : null;
}

/** Git deletes ignored files together with the worktree. These are worth a keep:
 *  a `.env*` file, a plan folder that is not the link to the shared one, and a
 *  repository of its own. Git lists that one as an entry with a slash at the end,
 *  and a bare one shows by its `HEAD` file. */
export function localFilesReason(dir: string): string | null {
  const ignored = inspect(
    ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", ":(glob)**/.env*", ":(glob)**/HEAD", PLAN_DIR],
    dir,
  ).split("\0").filter(Boolean);

  const planIsFolder = lstatSync(join(dir, PLAN_DIR), { throwIfNoEntry: false })?.isDirectory() === true;
  if (planIsFolder && (
    ignored.some((file) => file.startsWith(`${PLAN_DIR}/`)) || !inspect(["ls-files", "--", PLAN_DIR], dir)
  )) return "has a local plan folder";
  if (ignored.some((file) => file.endsWith("/") || basename(file) === "HEAD")) return "an ignored folder can be a git repository";
  const env = ignored.find((file) => file !== PLAN_DIR && !lstatSync(join(dir, file)).isSymbolicLink());
  return env === undefined ? null : `has a local .env file: ${env}`;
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
export function inspect(args: string[], cwd: string): string {
  const r = runGit(args, cwd);
  if (r.status !== 0 || r.stderr.trim()) {
    throw new CliError(ErrCode.IO, r.stderr.trim() || `git ${args.join(" ")} failed (exit ${r.status})`);
  }
  return r.stdout;
}
