import { realpathSync, statSync, type Stats } from "node:fs";
import { join, resolve } from "node:path";

import { getYacoHome } from "./yaco-home.ts";

/** Null also when it cannot be read: this is only an addition to the error of a damaged file. */
function statOf(file: string): Stats | null {
  try {
    return statSync(file);
  } catch {
    return null;
  }
}

/** In the yaco home, because the folder of a tasks file is a git repository. */
export const lastGoodPath = (file: string): string =>
  join(getYacoHome(), "last-good", statOf(file) ? realpathSync(file) : resolve(file));

/** For the end of the message that says that `file` is damaged. */
export function lastGoodHint(file: string): string {
  const copy = lastGoodPath(file);
  const mtime = statOf(copy)?.mtime;
  return mtime ? `. A copy of the text before its last change, at ${mtime.toISOString()}, is ${copy}` : "";
}
