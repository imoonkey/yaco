/** Resolve a working directory to its owning registered project.
 *
 *  A cwd can sit under more than one registered path when a parent directory
 *  and a child project are both registered. The owner is the **longest**
 *  registered path that is a prefix of (or equal to) the cwd, so the most
 *  specific registration wins.
 *
 *  Both the cwd and every registered path are canonicalized the same way the
 *  registry does (resolve + realpath, lexical fallback) so symlinks, `..`
 *  segments, and trailing slashes do not defeat the prefix test.
 */

import { resolveProjectForPath } from "../agent/projection.ts";
import type { Project } from "../paths/index.ts";
import { canonicalPath } from "./match.ts";

/** The registered project owning `cwd`, or null when the cwd is unregistered. */
export function findProjectForCwd(cwd: string, projects: Project[]): Project | null {
  const canonical = projects.map(({ name, path }) => ({ name, path: canonicalPath(path) }));
  const owner = resolveProjectForPath(canonicalPath(cwd), canonical);
  return owner && projects[canonical.indexOf(owner)]!;
}
