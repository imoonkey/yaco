/** The writers of the project registry, ${YACO_HOME}/projects.json.
 *
 *  Each change reads the whole list and writes it again, so it holds a lock: of two
 *  changes at the same time, the later write would drop what the other one added. The
 *  lock waits with a blocking sleep, so the app server changes the list through the CLI.
 *
 *  -> See: `doc/main/cli/paths.md`. */

import { existsSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";

import { CliError, ErrCode } from "../errors.ts";
import {
  ensureYacoHome, normalizePath, projectsRegistryPath, readProjects, type Project, type ProjectRecord,
} from "../paths/project-registry.ts";
import { withLockSync } from "../task/lock.ts";

const LOCK_TIMEOUT_MS = 5000;

/** The list to change. A file that cannot be read stops the change: a write would drop
 *  what is in it. */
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

/** Change the list under its lock. `change` returns the new list, or null to keep the old
 *  one; an error in it writes nothing. */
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

/** By rename, so a reader, which takes no lock, never sees half a file. A link and the
 *  mode of the file stay. */
function writeProjects(file: string, projects: Project[]): void {
  ensureYacoHome();
  const onDisk: ProjectRecord[] = projects.map(({ name, path }) => ({ id: name, path: normalizePath(path) }));
  const mode = existsSync(file) ? statSync(file).mode & 0o777 : 0o666;
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(onDisk, null, 2), { encoding: "utf-8", mode });
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** Canonical absolute path for duplicate comparison: collapses `.`/`..`
 *  and trailing slashes via resolve(), then resolves symlinks via realpath
 *  when the path exists on disk (falling back to the lexical form). Two
 *  inputs that name the same directory compare equal. */
function canonicalPath(p: string): string {
  const abs = resolve(p);
  try {
    return realpathSync(abs);
  } catch {
    return normalizePath(abs);
  }
}

/** URL-safe project name: letters, digits, dot, underscore, dash. The bare
 *  `.` and `..` segments are rejected — they are not safe path segments. */
const PROJECT_NAME_RE = /^[A-Za-z0-9._-]+$/;

function isUrlSafeName(name: string): boolean {
  return PROJECT_NAME_RE.test(name) && name !== "." && name !== "..";
}

/** Register a project. Validates a URL-safe name and an absolute existing
 *  directory other than $HOME, and rejects duplicate names or duplicate normalized paths
 *  (equivalent absolute paths compare equal). Throws CliError
 *  (INVALID/CONFLICT) on any failure. Returns the added project. */
export function addProject(input: { name: string; path: string }): Project {
  // Validate the original string (no trimming): the URL-safe charset already
  // excludes whitespace, so a leading/trailing space must be rejected, not
  // silently stripped into a different stored name.
  const name = typeof input.name === "string" ? input.name : "";
  if (!isUrlSafeName(name)) {
    throw new CliError(
      ErrCode.INVALID,
      `invalid project name: ${String(input.name)}. Use URL-safe characters [A-Za-z0-9._-] (not '.' or '..').`,
    );
  }
  const rawPath = typeof input.path === "string" ? input.path : "";
  if (!isAbsolute(rawPath)) {
    throw new CliError(ErrCode.INVALID, `path must be absolute: ${String(input.path)}`);
  }
  const resolved = resolve(rawPath);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new CliError(ErrCode.INVALID, `path is not an existing directory: ${resolved}`);
  }
  const path = canonicalPath(rawPath);
  // A project's `.yaco/` at $HOME would sit on top of the runtime home.
  if (path === canonicalPath(homedir())) {
    throw new CliError(ErrCode.INVALID, `path must not be the home directory: ${path}`);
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

/** Remove a project by name. Throws CliError(NOT_FOUND) when no project
 *  with that name is registered. Returns the removed project. */
export function removeProject(name: string): Project {
  let removed: Project | undefined;
  updateProjects((projects) => {
    removed = projects.find((p) => p.name === name);
    if (!removed) throw new CliError(ErrCode.NOT_FOUND, `project not found: ${name}`);
    return projects.filter((p) => p.name !== name);
  });
  return removed!;
}

/** Put the projects in the order of `names`, which must name each one once. */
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
