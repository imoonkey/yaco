import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** A folder for $PATH with a `git` that ignores the config of its environment, as a git
 *  before 2.38 ignores `safe.bareRepository`. */
export function oldGitDir(root: string): string {
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf-8" }).trim();
  const dir = join(root, "old-git");
  mkdirSync(dir);
  writeFileSync(join(dir, "git"), `#!/bin/sh\nunset GIT_CONFIG_COUNT\nexec '${real}' "$@"\n`, { mode: 0o755 });
  return dir;
}
