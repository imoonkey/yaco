/** The export audit pins the compiled code of this module to a measured stall, so each query has
 * a module of its own. -> See: `RULE_5_SQLITE` in doc/main/cli/exports.md */

import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { codexDbPath } from "./provider-home.ts";

export interface CodexThreadWindowRow {
  id: string;
  title: string | null;
  first_user_message: string | null;
  created_at: number;
  updated_at: number;
  git_branch: string | null;
  rollout_path: string | null;
  cwd: string;
}

/** `substr` and not `LIKE`: `%` and `_` are legal in a path, and `LIKE` ignores case. The root
 * `/` already ends in a separator. SQLite leaves the order of equal `updated_at` to the plan, so
 * `id` decides. */
export function codexThreadWindow(cwd: string, limit: number): CodexThreadWindowRow[] {
  if (!existsSync(codexDbPath())) return [];
  const prefix = cwd.endsWith("/") ? cwd : `${cwd}/`;
  try {
    const db = new DatabaseSync(codexDbPath(), { readOnly: true });
    try {
      return db
        .prepare(
          `SELECT id, title, first_user_message, created_at, updated_at, git_branch, rollout_path, cwd
           FROM threads WHERE (cwd = ? OR substr(cwd, 1, length(?)) = ?) AND archived = 0
             AND source NOT LIKE '{"subagent"%'
           ORDER BY updated_at DESC, id ASC LIMIT ?`,
        )
        .all(cwd, prefix, prefix, limit) as unknown as CodexThreadWindowRow[];
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}
