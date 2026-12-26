import { uniqueName } from "../unique-name.ts";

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
    `--unit=${ESCAPE_UNIT_PREFIX}${uniqueName()}`,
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

/** The command line of the server is that of the client that starts it. A `pkill -f` with a word of
 * the first prompt would end every session, so no session starts the server. Until it has one,
 * `exit-empty` is off. When the session is refused, another start can wait for this server. */
export const START_SERVER = ["start-server", ";",
  "set-option", "-soqF", "@yaco-exit-empty", "#{exit-empty}", ";", "set-option", "-s", "exit-empty", "off"];
/** With each session: the start before it can have ended in the middle. */
export const SERVER_HAS_SESSION = ["if-shell", "-F", "#{!=:#{@yaco-exit-empty},}",
  "set-option -sF exit-empty '#{@yaco-exit-empty}' ; set-option -su @yaco-exit-empty"];

const IS_AGENT_FORMAT = "#{m:*/agent-wrapper.sh*,#{pane_start_command}}";

export const KILL_SERVER = "kill-server-and-agents";
const REFUSAL = `refused: agents of yaco run on this tmux server. To end it with all of them: tmux ${KILL_SERVER}. ` +
  "For a server of your own, name its socket: env -u TMUX tmux -S <socket> kill-server";
/** On the default socket only: another one belongs to who made it. */
const HAS_AGENTS = "#{&&:#{||:#{m:/tmp/tmux-[0-9]*/default,#{socket_path}},#{m:/private/tmp/tmux-[0-9]*/default,#{socket_path}}}," +
  `#{S:#{W:#{P:#{?#{&&:${IS_AGENT_FORMAT},#{!=:#{pane_dead},1}},1,}}}}}`;
/** A wrapper that finds no server takes its end for a crash. So this one lives until each pane process
 * has ended, 10 s at most, and a second more for one whose session went just before. The script
 * ends the server too: its caller can be in one of the sessions. */
const END_SESSIONS = [
  'pids=$(echo $(tmux list-panes -a -F "##{pane_pid}") | tr " " ,)',
  'for s in $(tmux list-sessions -F "##{session_id}"); do tmux kill-session -t "$s"; done',
  'for i in $(seq 100); do ps -p "$pids" >/dev/null || break; sleep 0.1; done',
  "sleep 1; tmux kill-server",
].join("; ").replace(/["$]/g, "\\$&");
/** Far from the numbers that a user takes. */
const FIRST_ALIAS = 71_300;
/** For `source-file`. An alias is the whole word, so each abbreviation that tmux takes has its own. */
export const GUARD_SERVER = [
  ...["kill-server", "kill-serve", "kill-serv", "kill-ser"].map(name =>
    `${name}=if-shell -F "${HAS_AGENTS}" { display-message -p "${REFUSAL}" ; run-shell "exit 1" } { kill-server }`),
  `${KILL_SERVER}=set-option -s exit-empty off ; run-shell "${END_SESSIONS}" ; kill-server`,
].map((alias, i) => `set-option -s command-alias[${FIRST_ALIAS + i}] '${alias}'\n`).join("");

/** Without `=`, `foo` also finds `foo-2`. */
export const paneTarget = (handle: string, pane?: string): string => `=${handle}:${pane ? `.${pane}` : ""}`;

export const OPT_OUT_FORMAT = "#{==:#{@yaco},off}";

/** Without `-u` and a UTF-8 locale, tmux writes `_` for each other character. The second field
 * is set for a session that is not for the list. */
export const LIST_SESSIONS = ["-u", "list-sessions", "-F",
  `#{session_name}:#{?#{||:${OPT_OUT_FORMAT},${IS_AGENT_FORMAT}},1,}:#{session_created}:#{session_id}:#{pane_current_path}`];

export interface TmuxSession {
  name: string;
  path: string;
  hidden: boolean;
  /** ISO time. tmux has only seconds, so the milliseconds are the number of the session. */
  createdAt: string;
}

export const parseSessions = (output: string): TmuxSession[] =>
  [...output.matchAll(/^([^:\n]+):(1?):(\d+):\$(\d+):(.*)$/gm)].map(([, name, hidden, seconds, id, path]) => ({
    name: name!, path: path!, hidden: hidden === "1", createdAt: new Date(Number(seconds) * 1000 + Number(id) % 1000).toISOString(),
  }));

/** tmux expands `#`, but keeps a run of them before `[`, and a last `;` ends its command. */
export const tmuxFolder = (path: string): string => path.replace(/#+(?![#[])/g, "$&$&").replace(/;$/, "\\;");
