import { chmodSync, mkdirSync, readFileSync, statSync } from "node:fs";

import { lastGoodHint } from "./last-good.ts";
import { getYacoHome, projectsFile } from "./yaco-home.ts";

export interface Project {
  name: string;
  path: string;
}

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
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  return parseProjects(raw);
}

/** One bad record is an error for the whole file: the next write would delete it. */
function parseProjects(raw: string): Project[] {
  let parsed: unknown = null;
  try { parsed = JSON.parse(raw); } catch { /* reported below */ }
  const isRecord = (rec: Partial<ProjectRecord> | null) => typeof rec?.id === "string" && typeof rec.path === "string";
  if (!Array.isArray(parsed) || !parsed.every(isRecord)) {
    const file = projectsRegistryPath();
    throw new Error(`${file} is damaged: it is not a list of projects. Repair or remove it${lastGoodHint(file)}`);
  }
  return (parsed as ProjectRecord[]).map(toProject);
}

function toProject(rec: ProjectRecord): Project {
  return { name: rec.id, path: normalizePath(rec.path) };
}

export function normalizePath(p: string): string {
  return p.replace(/\/+$/, "") || "/";
}
