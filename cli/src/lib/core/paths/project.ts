/** Relative to the repo. The plan can be a git repo of its own, and a worktree must never be in
 * it. -> See: `doc/main/cli/paths.md` */

import { statSync } from "node:fs";
import { join } from "node:path";

export const PLAN_DIR = ".yaco/plan";
export const TASKS_DIR = ".yaco/plan/tasks";
export const WORKTREES_DIR = ".yaco/worktrees";

/** `doc/` counts only when there is no `docs/`. A link to a folder counts too. */
const DOCS_DIRS = ["docs", "doc"] as const;

export function resolveDocsDir(repoRoot: string): string {
  const isDir = (d: string): boolean =>
    statSync(join(repoRoot, d), { throwIfNoEntry: false })?.isDirectory() ?? false;
  return join(repoRoot, DOCS_DIRS.find(isDir) ?? DOCS_DIRS[0]);
}
