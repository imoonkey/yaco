/** Where the tmux server must live and how to put it there, how to name a folder and a
 *  session to it, and which of its sessions are for the list. Policy only — no I/O: each
 *  caller probes its own environment on the terms its runtime allows (the CLI synchronously,
 *  a server off its event loop) and applies this. */

import { randomUUID } from "node:crypto";

/** The transient scope the tmux server is escaped into. One scope per server,
 *  not systemd-run's per-invocation `run-p<pid>-i<id>.scope`: the cgroup belongs
 *  to the server, and every session is forked by that server into it. An
 *  anonymous scope per `new-session` names the shared cgroup after whichever
 *  session happened to start the server, and reports its whole CPU/memory
 *  footprint against that one session's command line.
 *
 *  The unit name is fresh per founding. A daemon a session forks (keychain's
 *  `ssh-agent`) stays in the cgroup after the server exits and keeps the scope
 *  loaded, so a fixed name would refuse every later founding. */
const ESCAPE_DESCRIPTION = "yaco tmux server (hosts every agent session)";
export const ESCAPE_UNIT_PREFIX = "yaco-tmux-server-";

/** `ManagedOOMPreference=avoid`: when the user slice is under memory pressure,
 *  systemd-oomd kills the LARGEST cgroup in it — not the one thrashing — and
 *  the scope hosting every agent session is always the largest. `avoid` makes
 *  it the last candidate rather than the first.
 *
 *  `OOMPolicy=continue`: when the kernel OOM killer takes one process in the
 *  scope, the default (`stop`) makes systemd stop the whole scope, and every
 *  agent session with it. `continue` limits the loss to that one process. */
function escapeFlags(): string[] {
  return [
    "--user",
    "--scope",
    `--unit=${ESCAPE_UNIT_PREFIX}${randomUUID().slice(0, 8)}`,
    "--property=ManagedOOMPreference=avoid",
    "--property=OOMPolicy=continue",
    "--collect",
    "--quiet",
  ];
}

/** argv form, for callers that spawn without a shell. */
export function cgroupEscapeArgv(): string[] {
  return ["systemd-run", ...escapeFlags(), `--description=${ESCAPE_DESCRIPTION}`];
}

/** Shell-string form, for callers that build a `tmux …` command line. */
export function cgroupEscapePrefix(): string {
  return `systemd-run ${escapeFlags().join(" ")} --description="${ESCAPE_DESCRIPTION}" `;
}

/** The leaf of a cgroup v2 `/proc/<pid>/cgroup`, whose one line reads
 *  "0::/user.slice/user-1000.slice/user@1000.service/app.slice/<leaf>". */
export function cgroupLeaf(procSelfCgroup: string): string | undefined {
  return procSelfCgroup.split("\n").find(l => l.startsWith("0::"))?.split("/").pop()?.trim();
}

/** Whether a process whose leaf cgroup is `leaf` needs the escape: a managed
 *  `.service` would take tmux down with it — on `systemctl restart`, or on a
 *  systemd-oomd kill, which SIGKILLs every process in the cgroup at once.
 *  `user@<uid>.service` is the user manager itself — direct membership means
 *  we're a top-level user process in a `.scope`, never directly in user@. */
export function needsCgroupEscape(leaf: string | undefined): boolean {
  return !!leaf && leaf.endsWith(".service") && !/^user@\d+\.service$/.test(leaf);
}

/** The exact pane of a session as the value of `-t`: without `=`, `foo` also finds `foo-2`.
 *  Without `pane` it is the active one. tmux refuses a pane that is not in the session. */
export const paneTarget = (handle: string, pane?: string): string => `=${handle}:${pane ? `.${pane}` : ""}`;

/** The user option of tmux that keeps a session away from yaco: `set @yaco off`. */
export const OPT_OUT_FORMAT = "#{==:#{@yaco},off}";

/** The arguments that list each session with its folder. The middle field is set for one
 *  that is not for the list: the user said no, or it is a session of yaco that ends now.
 *  Without `-u` and a UTF-8 locale, tmux writes `_` for each other character. */
export const LIST_SESSIONS = ["-u", "list-sessions", "-F",
  `#{session_name}:#{?#{||:${OPT_OUT_FORMAT},#{m:*/agent-wrapper.sh*,#{pane_start_command}}},1,}:#{pane_current_path}`];

export interface TmuxSession {
  name: string;
  /** The folder of its active pane. */
  path: string;
  hidden: boolean;
}

/** The output of LIST_SESSIONS. A session name has no colon. */
export const parseSessions = (output: string): TmuxSession[] =>
  [...output.matchAll(/^([^:\n]+):(1?):(.*)$/gm)].map(([, name, hidden, path]) => ({ name: name!, path: path!, hidden: hidden === "1" }));

/** A folder as the value of `-c`. tmux expands `#`, but keeps a run of them before `[`, and
 *  a last `;` ends its command. */
export const tmuxFolder = (path: string): string => path.replace(/#+(?![#[])/g, "$&$&").replace(/;$/, "\\;");
