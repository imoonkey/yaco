/** Only the command has the new token until it writes it, so the stop of the service of yaco must not
 * reach it. systemd signals the whole control group, and the CLI does not keep an ignored SIGTERM, so
 * it gets a scope. Elsewhere the process group that the caller gives it is sufficient. */
import { spawnSync } from "node:child_process";
import { cgroupEscapeNeeded } from "../tmux.ts";
import { which } from "../../which.ts";

/** For a command that hangs after yaco was killed: yaco has a shorter limit. */
const SCOPE = ["--user", "--scope", "--collect", "--quiet", "--property=RuntimeMaxSec=120"];

/** systemd-run replaces itself with the command, so the pid is that of the command. */
export function refreshCommand(command: string, args: string[]): [string, string[]] {
  const scoped =
    which(command) !== null && // Else the caller gets its ENOENT.
    cgroupEscapeNeeded() &&
    spawnSync("systemd-run", [...SCOPE, "true"], { stdio: "ignore", timeout: 5_000 }).status === 0;
  return scoped ? ["systemd-run", [...SCOPE, command, ...args]] : [command, args];
}
