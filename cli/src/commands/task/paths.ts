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
  if (value === undefined) return resolve(process.cwd());
  if (typeof value !== "string" || value.length === 0) {
    throw new CliError(ErrCode.USAGE, `--repo requires a value`);
  }
  return resolve(value);
}

/** Only for a read. A change from a plan folder could reach the wrong project, and miss its gate. */
export function resolveReadRoot(value: string | boolean | undefined): string {
  return value === undefined ? projectAround(process.cwd()) : resolveRepoRoot(value);
}

export function readTasksPath(repoFlag: string | boolean | undefined): string {
  return join(resolveReadRoot(repoFlag), TASKS_DIR);
}

/** A folder in a plan belongs to the nearest project around it that has tasks, or else to the
 * outermost one. */
export function projectAround(folder: string): string {
  if (!`${folder}/`.includes(`/${PLAN_DIR}/`) || existsSync(join(folder, TASKS_DIR))) return folder;
  const isPlan = folder.endsWith(`/${PLAN_DIR}`);
  return projectAround(isPlan ? folder.slice(0, -PLAN_DIR.length - 1) : dirname(folder));
}
