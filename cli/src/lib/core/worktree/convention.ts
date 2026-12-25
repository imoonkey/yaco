import { join } from "node:path";

import { WORKTREES_DIR } from "../paths/project.ts";

export const worktreePath = (repoRoot: string, slug: string): string =>
  join(repoRoot, WORKTREES_DIR, slug);

export const worktreeBranch = (slug: string): string => `task/${slug}`;
