/** One copy of the text before the last change, for the files whose loss hurts: the projects, the
 * schedules and the tasks. */

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { lastGoodPath } from "./paths/last-good.ts";
import { replaceFile } from "./replace-file.ts";

/** `text` is one that the caller could read: a damaged one would replace the good copy. */
export function keepLastGood(file: string, text: string): void {
  try {
    const copy = lastGoodPath(file);
    mkdirSync(dirname(copy), { recursive: true, mode: 0o700 });
    replaceFile(copy, text);
  } catch {
    // An agent in a sandbox cannot write to the yaco home, and its change must not fail for this.
  }
}
