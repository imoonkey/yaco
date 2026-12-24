/** The command line for a provider CLI that refreshes the token of a saved account.
 *
 *  The new token exists only in that process until it writes it, so the stop of the
 *  service that yaco runs in must not reach it. The provider CLIs set their own SIGTERM
 *  handling, so an inherited "ignore" has no effect: systemd signals the whole control
 *  group, and the command gets a scope of its own. Elsewhere its own process group, which
 *  the caller gives it, is sufficient.
 */

import { spawnSync } from "node:child_process";
import { cgroupEscapeNeeded } from "../tmux.ts";
import { which } from "../../which.ts";

/** The time limit is for a command that hangs after yaco was killed; yaco has a shorter one. */
const SCOPE = ["--user", "--scope", "--collect", "--quiet", "--property=RuntimeMaxSec=120"];

/** systemd-run replaces itself with the command, so the pid is that of the command. */
export function refreshCommand(command: string, args: string[]): [string, string[]] {
  const scoped =
    which(command) !== null && // Else the caller gets its ENOENT.
    cgroupEscapeNeeded() &&
    spawnSync("systemd-run", [...SCOPE, "true"], { stdio: "ignore", timeout: 5_000 }).status === 0;
  return scoped ? ["systemd-run", [...SCOPE, command, ...args]] : [command, args];
}
