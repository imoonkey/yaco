/** `doctor`, `agent status` and `agent start` must get the same answer. It does not start
 * `which`: some Linux installations do not have that command. */
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, resolve } from "node:path";

export function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Null when `cmd` is not on `$PATH`. */
export function which(cmd: string): string | null {
  const dirs = (process.env["PATH"] ?? "").split(delimiter);
  return dirs.map((dir) => resolve(dir, cmd)).find(isExecutable) ?? null;
}
