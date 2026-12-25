import { join } from "node:path";

import { WORKTREES_DIR } from "../paths/project.ts";

export const worktreePath = (repoRoot: string, slug: string): string =>
  join(repoRoot, WORKTREES_DIR, slug);

/** In the git folder of a worktree: the name of the branch that it began at. */
export const BASE_FILE = "yaco-base";

export const worktreeBranch = (slug: string): string => `task/${slug}`;
