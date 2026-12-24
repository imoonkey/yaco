/** YACO project registry — ${YACO_HOME}/projects.json.
 *
 *  The registry is a flat JSON array of {id, path} records. This module
 *  owns the on-disk shape, the normalized Project shape, and the read. The
 *  writers are in `core/project/registry.ts`, behind the CLI: they take a lock.
 */

import { chmodSync, mkdirSync, readFileSync, statSync } from "node:fs";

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

/** Make sure that ${YACO_HOME} is there and private: it holds logins, notices and what
 *  agents wrote. False when it is open to other users and only its owner, who is not this
 *  user, can close it, for example a volume of a container. */
export function ensureYacoHome(): boolean {
  const root = getYacoHome();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const { mode } = statSync(root);
  if (!(mode & 0o077)) return true;
  try {
    chmodSync(root, mode & 0o700);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EPERM") throw e;
    return false;
  }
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
