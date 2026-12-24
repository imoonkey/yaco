/** The check that git runs in no folder that only looks like a git directory. */

import { lstatSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

const exists = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** The files by which git knows a git directory. `HEAD` can be a link to a file that is not there. */
const hasGitLayout = (dir: string): boolean =>
  exists(join(dir, "HEAD")) && (exists(join(dir, "refs")) || exists(join(dir, "commondir")));

/** Looks where git looks: from `dir` up, first for `.git`, then at the folder itself. */
function find(dir: string): string | null {
  const dotGit = join(dir, ".git");
  if (statSync(dotGit, { throwIfNoEntry: false })?.isFile() || hasGitLayout(dotGit)) return null;
  if (hasGitLayout(dir)) return dir;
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
