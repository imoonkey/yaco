/** In a module of its own, because an import cycle between the mover and the provider adapters
 * would follow. */

import { realpathSync } from "node:fs";
import { resolve } from "node:path";

import { normalizePath } from "../paths/project-registry.ts";

export type MatchMode = "exact" | "prefix";

/** The physical path, or the lexical one when it does not exist. */
export function canonicalPath(p: string): string {
  const abs = resolve(p);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

/** Null when the path does not move. The slash after `oldPath` keeps `/foo/bar` from moving
 * `/foo/barn`. */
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
