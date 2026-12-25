import { existsSync } from "node:fs";

import { err, type Result } from "../../lib/core/result.ts";
import { ErrCode } from "../../lib/core/errors.ts";
import { dual } from "../../lib/core/render.ts";
import { resolveRepoRoot } from "../../lib/core/worktree/git.ts";
import { cleanupWorktree } from "../../lib/core/worktree/cleanup.ts";
import {
  cleanupMerged,
  type CleanupMergedResult,
  type MergedRow,
} from "../../lib/core/worktree/cleanup-merged.ts";

export interface CleanupHandlerOpts {
  json: boolean;
  force?: boolean;
  base?: string;
}

export function runCleanup(slug: string, opts: CleanupHandlerOpts): Result<unknown> {
  const cwd = process.cwd();
  const repoRoot = resolveRepoRoot(cwd);
  const result = cleanupWorktree(slug, { force: opts.force, base: opts.base });
  return dual(opts.json, result, () =>
    `cleaned up '${result.slug}' (worktree: ${result.removed.worktree ? "removed" : "absent"}, branch: ${result.removed.branch ? "removed" : "absent"})\n` +
    (existsSync(cwd) ? "" : `This shell is in the deleted folder: cd ${repoRoot}\n`),
  );
}

export interface CleanupMergedHandlerOpts {
  json: boolean;
  base?: string;
  yes?: boolean;
}

export function runCleanupMerged(opts: CleanupMergedHandlerOpts): Result<unknown> {
  const run = opts.yes === true;
  const result = cleanupMerged({ base: opts.base, run });
  const failed = result.worktrees.filter((row) => row.error).length;
  if (failed > 0) {
    return err(ErrCode.CONFLICT, `${failed} not deleted completely\n${renderMerged(result, run)}`, result);
  }
  return dual(opts.json, result, () => renderMerged(result, run));
}

function renderMerged({ worktrees }: CleanupMergedResult, run: boolean): string {
  const verb = (row: MergedRow): string =>
    row.error ? "failed" : row.action === "delete" && run ? "deleted" : row.action;
  const width = Math.max(0, ...worktrees.map((row) => row.slug.length));
  const lines = worktrees.map((row) =>
    `${verb(row).padEnd(7)}  ${row.slug.padEnd(width)}  ${row.error ?? row.reason}`);
  const count = (name: string): number => worktrees.filter((row) => verb(row) === name).length;
  const total = run
    ? `${count("deleted")} deleted, ${count("keep")} kept.`
    : `${count("delete")} to delete, ${count("keep")} to keep.${count("delete") ? " Run again with --yes to delete." : ""}`;
  return `${[...lines, total].join("\n")}\n`;
}
