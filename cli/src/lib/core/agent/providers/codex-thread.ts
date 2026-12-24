/** The export audit pins the compiled code of this module to a measured stall, so the query has a
 * module of its own. -> See: `RULE_5_SQLITE` in doc/main/cli/exports.md */

import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { codexDbPath } from "./provider-home.ts";

export interface CodexThreadRow {
  title: string | null;
  first: string | null;
}

/** Null when the database is absent, unreadable, or has no such row. */
export function codexThreadRow(sessionId: string): CodexThreadRow | null {
  if (!existsSync(codexDbPath())) return null;
  try {
    const db = new DatabaseSync(codexDbPath(), { readOnly: true });
    try {
      const row = db
        .prepare("SELECT title, first_user_message FROM threads WHERE id = ?")
        .get(sessionId) as { title: string | null; first_user_message: string | null } | undefined;
      return row ? { title: row.title ?? null, first: row.first_user_message ?? null } : null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}
