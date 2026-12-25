import { accessSync, constants, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

import { CliError, ErrCode } from "./errors.ts";
import { replaceFile } from "./replace-file.ts";

/** As in gitignore, spaces at the end of a line do not count, and those at its start do. An
 * unreadable file is an error: a write would replace it. */
export function ensureLine(filePath: string, entry: string): boolean {
  let current = "";
  try {
    current = readFileSync(filePath, "utf-8");
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new CliError(ErrCode.IO, `could not read ${filePath}: ${(error as Error).message}`);
    }
  }
  if (current.split(/\r?\n/).some((line) => line.trimEnd() === entry)) return false;

  const prefix = current.length > 0 && !current.endsWith("\n") ? "\n" : "";
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    // A rename would also replace a read-only file.
    if (existsSync(filePath)) accessSync(filePath, constants.W_OK);
    replaceFile(filePath, current + prefix + entry + "\n");
  } catch (error: unknown) {
    throw new CliError(ErrCode.IO, `could not write ${filePath}: ${(error as Error).message}`);
  }
  return true;
}
