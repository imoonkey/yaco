import { join, resolve } from "node:path";

import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { TASKS_DIR } from "../../lib/core/paths/index.ts";

export function resolveTaskPaths(repoFlag: string | boolean | undefined): { tasksPath: string } {
  return { tasksPath: join(resolveRepoRoot(repoFlag), TASKS_DIR) };
}

/** Only here the current folder counts: the shared reads get the root as an argument. */
export function resolveRepoRoot(value: string | boolean | undefined): string {
  if (value === undefined) return resolve(process.cwd());
  if (typeof value !== "string" || value.length === 0) {
    throw new CliError(ErrCode.USAGE, `--repo requires a value`);
  }
  return resolve(value);
}
