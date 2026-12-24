/** Pure path-matching helpers for project move.
 *
 *  These are provider-agnostic: both the generic mover (YACO sessions and
 *  registry) and the provider move adapters translate cwd-keyed paths through
 *  the same exact/prefix semantics. In a module of their own
 *  `core/project/move.ts` and `core/agent/providers/project-move.ts`
 *  share them without an import cycle.
 */

import { realpathSync } from "node:fs";
import { resolve } from "node:path";

import { normalizePath } from "../paths/project-registry.ts";

export type MatchMode = "exact" | "prefix";

/** The physical path, or the lexical one when it does not exist. Two inputs that name the
 *  same directory compare equal. */
export function canonicalPath(p: string): string {
  const abs = resolve(p);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

/** Translate one path under the move. Returns null when no rewrite applies.
 *
 *  exact: only paths equal to `oldPath` rewrite to `newPath`.
 *  prefix: also rewrite paths under `oldPath + "/"`, mapping the suffix into
 *  `newPath + suffix`. The trailing-slash boundary stops `/foo/barn` from
 *  matching `/foo/bar`. */
export function translatePath(
  candidate: string,
  oldPath: string,
  newPath: string,
  mode: MatchMode,
): string | null {
  const c = normalizePath(candidate);
  const o = normalizePath(oldPath);
  const n = normalizePath(newPath);
  if (c === o) return n;
  if (mode === "prefix" && c.startsWith(o + "/")) {
    return n + c.slice(o.length);
  }
  return null;
}
