/** The longest registered path wins, because a folder and its parent can both be registered. The
 * paths are physical, so that a link or `..` makes no difference. */

import { resolveProjectForPath } from "../agent/projection.ts";
import type { Project } from "../paths/index.ts";
import { canonicalPath } from "./match.ts";

export function findProjectForCwd(cwd: string, projects: Project[]): Project | null {
  const canonical = projects.map(({ name, path }) => ({ name, path: canonicalPath(path) }));
  const owner = resolveProjectForPath(canonicalPath(cwd), canonical);
  return owner && projects[canonical.indexOf(owner)]!;
}
