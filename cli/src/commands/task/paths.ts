/** Path + repo resolution shared by every `yaco task` subcommand.
 *
 *  Emits absolute filesystem paths under the fixed `.yaco/plan/` layout.
 */

import { join, resolve } from "node:path";

import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { TASKS_DIR } from "../../lib/core/paths/index.ts";

export function resolveTaskPaths(repoFlag: string | boolean | undefined): { tasksPath: string } {
  return { tasksPath: join(resolveRepoRoot(repoFlag), TASKS_DIR) };
}

/** The `--repo` flag as an absolute root, defaulting to the working directory.
 *
 *  This is the command edge, and the only place the working directory is
 *  consulted: the shared reads below take the resolved root as an argument. */
export function resolveRepoRoot(value: string | boolean | undefined): string {
  if (value === undefined) return resolve(process.cwd());
  if (typeof value !== "string" || value.length === 0) {
    throw new CliError(ErrCode.USAGE, `--repo requires a value`);
  }
  return resolve(value);
}
