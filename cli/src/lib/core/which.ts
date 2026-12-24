/** The one `$PATH` lookup in the CLI.
 *
 *  `doctor` (is `yaco`/`tmux`/`git`/a provider installed?), `agent status`
 *  (the provider line of the status footer) and `agent start` (the refusal
 *  before a session is created) all ask the same question, and they must all
 *  get the same answer: a machine where `doctor` reports `claude: not found`
 *  is exactly the machine where `yaco claude` must refuse. Three private
 *  copies of this is how they drift.
 *
 *  The absolute path, not a boolean, because `doctor` reports it. It starts no
 *  `which`: some Linux installations do not have that command.
 */
import { statSync } from "node:fs";
import { delimiter, resolve } from "node:path";

/** A file that at least one of user, group and others can execute. */
export function isExecutable(path: string): boolean {
  try {
    const st = statSync(path);
    return st.isFile() && (st.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/** The absolute path of the command `cmd`, or null when it is not on `$PATH`. */
export function which(cmd: string): string | null {
  const dirs = (process.env["PATH"] ?? "").split(delimiter);
  return dirs.map((dir) => resolve(dir, cmd)).find(isExecutable) ?? null;
}
