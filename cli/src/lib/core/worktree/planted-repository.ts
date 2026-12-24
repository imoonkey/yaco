/** The check that git runs in no folder that only looks like a git directory. */

import { lstatSync, realpathSync, statSync, type Stats } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Git goes on past an entry that it cannot read, as if it were not there. */
function look(read: (path: string) => Stats, path: string): Stats | null {
  try {
    return read(path);
  } catch {
    return null;
  }
}

const exists = (path: string): boolean => look(lstatSync, path) !== null;

/** The files by which git knows a git directory. `HEAD` can be a link to a file that is not there. */
const hasGitLayout = (dir: string): boolean =>
  exists(join(dir, "HEAD")) && (exists(join(dir, "refs")) || exists(join(dir, "commondir")));

/** Whether `dir` is a `.git` folder or a part of one, as the git directory of a submodule is.
 *  A `.git` entry on the way is the root of a worktree, whose files come from the repository. */
function isInGitDirectory(dir: string): boolean {
  if (basename(dir) === ".git") return true;
  return dirname(dir) !== dir && !exists(join(dir, ".git")) && isInGitDirectory(dirname(dir));
}

/** Looks where git looks: from `dir` up, first for `.git`, then at the folder itself. */
function find(dir: string): string | null {
  const dotGit = join(dir, ".git");
  if (look(statSync, dotGit)?.isFile() || hasGitLayout(dotGit)) return null;
  if (hasGitLayout(dir)) return isInGitDirectory(dir) ? null : dir;
  return dirname(dir) === dir ? null : find(dirname(dir));
}

/** The error of a git command in `cwd` when git would take a folder without `.git` for the
 *  repository, else null. Git obeys the config in that folder, which can name a program, and
 *  a clone can bring such a folder. A bare repository is refused too. `safe.bareRepository`
 *  does the same, but only from git 2.38. */
export function plantedRepositoryError(cwd: string): string | null {
  let dir: string;
  try {
    dir = realpathSync(cwd);
  } catch {
    return null; // Git cannot start there.
  }
  const planted = find(dir);
  return planted && `${planted} has the layout of a git directory, but is no .git folder; yaco does not run git there`;
}
