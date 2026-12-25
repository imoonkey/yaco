import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { PLAN_DIR, TASKS_DIR } from "../../lib/core/paths/index.ts";

export function resolveTaskPaths(repoFlag: string | boolean | undefined): { tasksPath: string } {
  return { tasksPath: join(resolveRepoRoot(repoFlag), TASKS_DIR) };
}

/** For a change of a task that must be there. Its lock would make the folders of the tasks. */
export function existingTasksPath(repoFlag: string | boolean | undefined): string {
  const { tasksPath } = resolveTaskPaths(repoFlag);
  if (existsSync(tasksPath)) return tasksPath;
  throw new CliError(ErrCode.NOT_FOUND, `no tasks at ${tasksPath} — run it in the root of the project, or give --repo <path>`);
}

export function resolveRepoRoot(value: string | boolean | undefined): string {
  if (value === undefined) return projectRootFrom(process.cwd());
  if (typeof value !== "string" || value.length === 0) {
    throw new CliError(ErrCode.USAGE, `--repo requires a value`);
  }
  return resolve(value);
}

/** A folder in a plan belongs to the nearest project around it that has tasks. */
function projectRootFrom(folder: string): string {
  if (!`${folder}/`.includes(`/${PLAN_DIR}/`)) return folder;
  for (let dir = folder; dir !== dirname(dir); dir = dirname(dir)) {
    if (existsSync(join(dir, TASKS_DIR))) return dir;
  }
  return folder;
}
