/** YACO project registry — ${YACO_HOME}/projects.json.
 *
 *  The registry is a flat JSON array of {id, path} records. This module
 *  owns the on-disk shape, the normalized Project shape, and the read. The
 *  writers are in `core/project/registry.ts`, behind the CLI: they take a lock.
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";

import { getYacoHome, projectsFile } from "./yaco-home.ts";

/** Normalized project shape consumed by app/server and CLI surfaces. */
export interface Project {
  name: string;
  path: string;
}

/** On-disk record shape. Persisted as `{id, path}` to keep the JSON
 *  compatible with prior Workflow versions. */
export interface ProjectRecord {
  id: string;
  path: string;
}

/** Absolute path to projects.json (alias for projectsFile()). */
export function projectsRegistryPath(): string {
  return projectsFile();
}

/** Create ${YACO_HOME} (and any parents) if missing. */
export function ensureYacoHome(): void {
  const root = getYacoHome();
  if (!existsSync(root)) mkdirSync(root, { recursive: true });
}

/** Read projects.json. Missing file ⇒ empty list (and the file is
 *  created lazily on the first write). */
export function readProjects(): Project[] {
  let raw: string;
  try {
    raw = readFileSync(projectsRegistryPath(), "utf-8");
  } catch (e) {
    // Only a missing file is an empty list. One that cannot be read is an error.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  const parsed = JSON.parse(raw) as ProjectRecord[];
  return parsed.map(toProject);
}

function toProject(rec: ProjectRecord): Project {
  return { name: rec.id, path: normalizePath(rec.path) };
}

/** A path without its trailing slashes. */
export function normalizePath(p: string): string {
  return p.replace(/\/+$/, "") || "/";
}
