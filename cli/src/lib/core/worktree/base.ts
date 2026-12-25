/** The branch that a worktree began at. In its git folder, so that it goes with the worktree. */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { BASE_FILE } from "./convention.ts";
import { worktreeGitDir } from "./git.ts";

const baseFile = (worktreeDir: string): string => join(worktreeGitDir(worktreeDir), BASE_FILE);

export const rememberBase = (worktreeDir: string, base: string): void => writeFileSync(baseFile(worktreeDir), base);

/** Null for a worktree of git itself, or of a yaco that did not keep it. */
export function rememberedBase(worktreeDir: string): string | null {
  if (!existsSync(worktreeDir)) return null;
  const file = baseFile(worktreeDir);
  return existsSync(file) ? readFileSync(file, "utf-8").trim() : null;
}
