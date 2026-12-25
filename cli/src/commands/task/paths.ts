import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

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
  if (value === undefined) return resolve(`${process.cwd()}/`.split(`/${PLAN_DIR}/`)[0]!);
  if (typeof value !== "string" || value.length === 0) {
    throw new CliError(ErrCode.USAGE, `--repo requires a value`);
  }
  return resolve(value);
}
