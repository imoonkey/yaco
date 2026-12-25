/** In a module of its own, because an import cycle between the mover and the provider adapters
 * would follow. */

import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { normalizePath } from "../paths/project-registry.ts";

export type MatchMode = "exact" | "prefix";

export function canonicalPath(p: string): string {
  const abs = resolve(p);
  try {
    return realpathSync.native(abs); // The other one keeps the case that the caller gave.
  } catch {
    return abs;
  }
}

/** Also for a path that is gone: its nearest folder that is there decides. */
export function physicalPath(path: string): string {
  const abs = resolve(path);
  const parent = dirname(abs);
  return existsSync(abs) || parent === abs ? canonicalPath(abs) : join(physicalPath(parent), basename(abs));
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
