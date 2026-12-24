/** Each change writes the whole list, so without the lock one of two changes at the same time is
 * lost. The lock waits with a blocking sleep, so the app server changes the list through the
 * CLI. -> See: `doc/main/cli/paths.md` */

import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";

import { CliError, ErrCode } from "../errors.ts";
import {
  ensureYacoHome, normalizePath, projectsRegistryPath, readProjects, type Project, type ProjectRecord,
} from "../paths/project-registry.ts";
import { replaceFile } from "../replace-file.ts";
import { canonicalPath } from "./match.ts";
import { withLockSync } from "../task/lock.ts";

const LOCK_TIMEOUT_MS = 5000;

/** A file that cannot be read stops the change: a write would drop what is in it. */
export function readProjectsToChange(): Project[] {
  try {
    return readProjects();
  } catch (e) {
    const file = projectsRegistryPath();
    throw new CliError(
      ErrCode.ENV,
      `projects.json: ${(e as Error).message} at ${file}; refusing to overwrite (repair the file or remove it)`,
    );
  }
}

/** `change` returns null to keep the old list; an error in it writes nothing. */
export function updateProjects(change: (projects: Project[]) => Project[] | null): Project[] | null {
  const file = registryTarget();
  return withLockSync(file, () => {
    const projects = change(readProjectsToChange());
    if (projects) writeProjects(file, projects);
    return projects;
  }, { timeoutMs: LOCK_TIMEOUT_MS, command: "yaco project" });
}

/** The file behind a link: all writers of one file then use one lock. */
function registryTarget(): string {
  const path = projectsRegistryPath();
  return existsSync(path) ? realpathSync(path) : path;
}

function writeProjects(file: string, projects: Project[]): void {
  ensureYacoHome();
  const onDisk: ProjectRecord[] = projects.map(({ name, path }) => ({ id: name, path: normalizePath(path) }));
  replaceFile(file, JSON.stringify(onDisk, null, 2));
}

/** `.` and `..` are not safe as a part of a path. */
const PROJECT_NAME_RE = /^[A-Za-z0-9._-]+$/;

function isUrlSafeName(name: string): boolean {
  return PROJECT_NAME_RE.test(name) && name !== "." && name !== "..";
}

export function addProject(input: { name: string; path: string }): Project {
  const rawPath = typeof input.path === "string" ? input.path : "";
  if (!isAbsolute(rawPath)) {
    throw new CliError(ErrCode.INVALID, `path must be absolute: ${String(input.path)}`);
  }
  const resolved = resolve(rawPath);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new CliError(ErrCode.INVALID, `path is not an existing directory: ${resolved}`);
  }
  const path = canonicalPath(rawPath);
  // The `.yaco/` of the project would be the home of yaco itself.
  if (path === canonicalPath(homedir())) {
    throw new CliError(ErrCode.INVALID, `path must not be the home directory: ${path}`);
  }
  // Without a trim: a space at an end is an error, not another name.
  const name = typeof input.name === "string" ? input.name : "";
  if (!isUrlSafeName(name)) {
    throw new CliError(
      ErrCode.INVALID,
      `invalid project name: ${String(input.name)}. Use URL-safe characters [A-Za-z0-9._-] (not '.' or '..').`,
    );
  }

  const project: Project = { name, path };
  updateProjects((projects) => {
    if (projects.some((p) => p.name === name)) {
      throw new CliError(ErrCode.CONFLICT, `project name already registered: ${name}`);
    }
    if (projects.some((p) => canonicalPath(p.path) === path)) {
      throw new CliError(ErrCode.CONFLICT, `project path already registered: ${path}`);
    }
    return [...projects, project];
  });
  return project;
}

export function removeProject(name: string): Project {
  let removed: Project | undefined;
  updateProjects((projects) => {
    removed = projects.find((p) => p.name === name);
    if (!removed) throw new CliError(ErrCode.NOT_FOUND, `project not found: ${name}`);
    return projects.filter((p) => p.name !== name);
  });
  return removed!;
}

/** `names` must have each project once. */
export function reorderProjects(names: string[]): Project[] {
  return updateProjects((projects) => {
    const byName = new Map(projects.map((project) => [project.name, project]));
    const unknown = names.find((name) => !byName.has(name));
    if (unknown !== undefined) throw new CliError(ErrCode.INVALID, `unknown project: ${unknown}`);
    if (names.length !== projects.length) {
      throw new CliError(ErrCode.INVALID, "order must include every project exactly once");
    }
    if (byName.size !== projects.length) {
      throw new CliError(ErrCode.CONFLICT, "two registered projects have the same name");
    }
    if (new Set(names).size !== names.length) {
      throw new CliError(ErrCode.INVALID, "order must include every project exactly once");
    }
    return names.map((name) => byName.get(name)!);
  })!;
}
