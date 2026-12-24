import { randomUUID } from "node:crypto";

/** The unit name is new for each start of a server: a daemon that a session forked (`ssh-agent`)
 * keeps the old scope loaded, and a fixed name would then refuse the next start. */
const ESCAPE_DESCRIPTION = "yaco tmux server (hosts every agent session)";
export const ESCAPE_UNIT_PREFIX = "yaco-tmux-server-";

/** `avoid`: systemd-oomd kills the largest cgroup first, and that is this one. `continue`: with
 * the default, `stop`, an OOM kill of one process ends every agent session. */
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

export function cgroupEscapeArgv(): string[] {
  return ["systemd-run", ...escapeFlags(), `--description=${ESCAPE_DESCRIPTION}`];
}

export function cgroupEscapePrefix(): string {
  return `systemd-run ${escapeFlags().join(" ")} --description="${ESCAPE_DESCRIPTION}" `;
}

export function cgroupLeaf(procSelfCgroup: string): string | undefined {
  return procSelfCgroup.split("\n").find(l => l.startsWith("0::"))?.split("/").pop()?.trim();
}

/** A stop or an OOM kill of a `.service` takes its whole cgroup, with tmux in it.
 * `user@<uid>.service` is the user manager itself. */
export function needsCgroupEscape(leaf: string | undefined): boolean {
  return !!leaf && leaf.endsWith(".service") && !/^user@\d+\.service$/.test(leaf);
}

/** Without `=`, `foo` also finds `foo-2`. */
export const paneTarget = (handle: string, pane?: string): string => `=${handle}:${pane ? `.${pane}` : ""}`;

export const OPT_OUT_FORMAT = "#{==:#{@yaco},off}";

/** Without `-u` and a UTF-8 locale, tmux writes `_` for each other character. The middle field is
 * set for a session that is not for the list. */
export const LIST_SESSIONS = ["-u", "list-sessions", "-F",
  `#{session_name}:#{?#{||:${OPT_OUT_FORMAT},#{m:*/agent-wrapper.sh*,#{pane_start_command}}},1,}:#{pane_current_path}`];

export interface TmuxSession {
  name: string;
  path: string;
  hidden: boolean;
}

/** A session name has no colon. */
export const parseSessions = (output: string): TmuxSession[] =>
  [...output.matchAll(/^([^:\n]+):(1?):(.*)$/gm)].map(([, name, hidden, path]) => ({ name: name!, path: path!, hidden: hidden === "1" }));

/** tmux expands `#`, but keeps a run of them before `[`, and a last `;` ends its command. */
export const tmuxFolder = (path: string): string => path.replace(/#+(?![#[])/g, "$&$&").replace(/;$/, "\\;");
