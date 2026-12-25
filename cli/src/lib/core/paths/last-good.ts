import { realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { getYacoHome } from "./yaco-home.ts";

const isThere = (file: string) => statSync(file, { throwIfNoEntry: false });

/** In the yaco home, because the folder of a tasks file is a git repository. */
export const lastGoodPath = (file: string): string =>
  join(getYacoHome(), "last-good", isThere(file) ? realpathSync(file) : resolve(file));

/** For the end of the message that says that `file` is damaged. */
export function lastGoodHint(file: string): string {
  const copy = lastGoodPath(file);
  const mtime = isThere(copy)?.mtime;
  return mtime ? `. A copy of the text before its last change, at ${mtime.toISOString()}, is ${copy}` : "";
}
