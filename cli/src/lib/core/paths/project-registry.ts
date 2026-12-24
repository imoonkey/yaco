/** Only the read. The writers take a lock, so they are in `core/project/registry.ts`, behind the
 * CLI. */

import { chmodSync, mkdirSync, readFileSync, statSync } from "node:fs";

import { getYacoHome, projectsFile } from "./yaco-home.ts";

export interface Project {
  name: string;
  path: string;
}

/** The names of the fields on the disk. */
export interface ProjectRecord {
  id: string;
  path: string;
}

export function projectsRegistryPath(): string {
  return projectsFile();
}

/** Private, because it holds logins, notices and what agents wrote. False when other users can
 * open it and only its owner, who is not this user, can close it, for example a volume of a
 * container. */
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

export function normalizePath(p: string): string {
  return p.replace(/\/+$/, "") || "/";
}
