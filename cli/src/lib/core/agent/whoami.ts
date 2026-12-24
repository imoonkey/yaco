import { execFileSync } from "child_process";
import { basename } from "path";
import { readStates, sessionOwners } from "./session-state.ts";
import { listProviders } from "./providers/index.ts";
import { OPT_OUT_FORMAT } from "./tmux-escape.ts";
import { isValidSessionHandle, PENDING_SESSION_ID, type SessionState } from "./model.ts";

export type WhoamiSource = "tmux-pane" | "session-id" | "ancestor-pid";

export interface WhoamiMatch {
  handle: string;
  source: WhoamiSource;
}

export interface WhoamiProcessInfo {
  pid: number;
  ppid: number;
  args?: string;
}

interface Pane {
  handle: string;
  /** The first process in the pane. */
  pid: number;
}

interface ResolveWhoamiOptions {
  /** The provider session id of a hook payload. */
  hookSessionId?: string;
  env?: Record<string, string | undefined>;
  currentPid?: number;
  states?: readonly SessionState[];
  processes?: readonly WhoamiProcessInfo[];
  readPane?: (pane: string) => Pane | null;
}

/** Session-id env vars carried inside a provider TUI, aggregated from every
 *  registered adapter so a new provider needs no edit here. In a Codex app-server
 *  only those of Codex: any other comes from the agent that started the server. */
function sessionIdEnvKeys(inAppServer: boolean): readonly string[] {
  return listProviders()
    .filter(({ id }) => !inAppServer || id === "codex")
    .flatMap((provider) => provider.sessionId.envKeys);
}

function readTmuxPane(pane: string): Pane | null {
  try {
    const output = execFileSync(
      "tmux",
      ["display-message", "-p", "-t", pane, "#{session_name}:#{pane_pid}"], // A session name has no colon.
      { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], timeout: 5000 },
    ).trim();
    const [handle, pid] = output.split(":");
    return handle ? { handle, pid: Number(pid) } : null;
  } catch {
    return null;
  }
}

function readProcesses(): WhoamiProcessInfo[] {
  try {
    // -ww: args must not be cut at $COLUMNS, or an app-server is not recognized.
    const output = execFileSync("ps", ["-ww", "-eo", "pid=,ppid=,args="], {
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 5000,
      maxBuffer: 64 * 1024 * 1024, // args make this output large
    });
    const processes: WhoamiProcessInfo[] = [];
    for (const line of output.split("\n")) {
      const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
      if (!match) continue;
      processes.push({
        pid: parseInt(match[1]!, 10),
        ppid: parseInt(match[2]!, 10),
        args: match[3]!,
      });
    }
    return processes;
  } catch {
    return [];
  }
}

function firstKnownSessionId(env: Record<string, string | undefined>, inAppServer: boolean): string | null {
  for (const key of sessionIdEnvKeys(inAppServer)) {
    const value = env[key]?.trim();
    if (value && value !== PENDING_SESSION_ID) return value;
  }
  return null;
}

function ancestorDistances(
  processes: readonly WhoamiProcessInfo[],
  currentPid: number,
): Map<number, number> {
  const parentByPid = new Map<number, number>();
  for (const process of processes) {
    parentByPid.set(process.pid, process.ppid);
  }

  const distances = new Map<number, number>();
  let pid = currentPid;
  let distance = 0;

  while (pid > 0 && !distances.has(pid)) {
    distances.set(pid, distance);
    const parent = parentByPid.get(pid);
    if (parent === undefined || parent === pid) break;
    pid = parent;
    distance++;
  }

  return distances;
}

/** All ancestors are in the list: pid 1 is hidden from other users on some machines. */
function knowsAncestors(processes: readonly WhoamiProcessInfo[], distances: ReadonlyMap<number, number>): boolean {
  const listed = new Set(processes.map(({ pid }) => pid));
  return [...distances.keys()].every((pid) => pid === 1 || listed.has(pid));
}

/** A Codex app-server runs the threads of many TUIs in one process, so its
 *  environment and its ancestors name the session that started it, not the
 *  session that an event or a tool call belongs to. The subcommand comes before
 *  the first option; after it, the same words are a prompt. */
const CODEX_APP_SERVER = /^(?:(?! -).)*\bcodex(?:\.js)?\s+app-server\b/;

/** An agent that another agent runs (`codex exec`, `claude -p`): the ancestors have both.
 *  A launcher with the name of its agent has the same arguments, so it does not count. */
function isNested(ancestors: readonly WhoamiProcessInfo[]): boolean {
  const agents = new Set<string>(listProviders().map(({ executable }) => executable));
  const runs = ancestors.map(({ args = "" }) => args.split(" ")).filter(([program]) => agents.has(basename(program!)));
  return new Set(runs.map(([program, ...args]) => [basename(program!), ...args].join(" "))).size > 1;
}

/** Resolve the calling process to its session.
 *
 *  A hook payload names its session, so an owner of that id wins; of two owners
 *  (a thread resumed while it is open) the one in the calling pane, else the
 *  newest. An id that no session holds is a new one in the same pane (`/clear`,
 *  `/new`), and then the ancestors decide: the pid of the state, or the process of the
 *  pane when that pid does not run. The id of a nested agent is not that of the session. Under a shared Codex
 *  app-server only the session id is evidence, and a hook whose ancestors cannot all
 *  be read counts as under one. */
export function resolveWhoamiMatch(options: ResolveWhoamiOptions = {}): WhoamiMatch | null {
  const env = options.env ?? process.env;
  const states = options.states ?? readStates();
  const byHandle = new Map(states.map((state) => [state.handle, state]));
  const ownPane = (): Pane | null => {
    const pane = env["TMUX_PANE"];
    return pane ? (options.readPane ?? readTmuxPane)(pane) : null;
  };

  const { hookSessionId } = options;
  const owners = hookSessionId ? sessionOwners(states, hookSessionId) : [];
  if (owners.length === 1) return { handle: owners[0]!.handle, source: "session-id" };

  const currentPid = options.currentPid ?? process.pid;
  const processes = options.processes ?? readProcesses();
  const distances = ancestorDistances(processes, currentPid);
  const ancestors = processes.filter(({ pid }) => distances.has(pid));
  const inAppServer = ancestors.some(({ args }) => CODEX_APP_SERVER.test(args ?? ""));

  if (hookSessionId !== undefined) {
    const ownProcess = !inAppServer && knowsAncestors(processes, distances);
    if (owners.length > 1) {
      const inPane = ownProcess ? ownPane()?.handle : null;
      const owner = owners.find(({ handle }) => handle === inPane) ?? owners[0]!;
      return { handle: owner.handle, source: "session-id" };
    }
    if (!ownProcess || isNested(ancestors)) return null;
  }

  // A detached agent (`nohup codex exec &`) keeps the environment of the agent that began
  // it, so for a new id only the ancestors are evidence.
  const isHook = hookSessionId !== undefined;
  // A session can have a second pane, with an agent of its own.
  const isOfOtherAgent = ({ pid }: SessionState): boolean => !distances.has(pid) && processes.some((process) => process.pid === pid);
  const pane = inAppServer ? null : ownPane();
  const inPane = pane ? byHandle.get(pane.handle) : undefined;
  const isOfUser = inPane?.pane !== undefined && inPane.pane !== env["TMUX_PANE"];
  if (pane && inPane && !isOfUser && (!isHook || (distances.has(pane.pid) && !isOfOtherAgent(inPane)))) {
    return { handle: pane.handle, source: "tmux-pane" };
  }

  const sessionId = isHook ? null : firstKnownSessionId(env, inAppServer);
  if (sessionId) {
    const match = sessionOwners(states, sessionId)[0];
    if (match) return { handle: match.handle, source: "session-id" };
  }

  if (inAppServer) return null;
  const ancestorMatch = states
    .filter((state) => state.pid > 0 && distances.has(state.pid))
    .sort((a, b) => distances.get(a.pid)! - distances.get(b.pid)!)[0];

  if (ancestorMatch) {
    return { handle: ancestorMatch.handle, source: "ancestor-pid" };
  }

  return null;
}

/** `codex exec` and its short name, also after options with or without a value. A prompt whose
 *  first words read the same counts too: such an agent is then only not managed. */
const CODEX_EXEC = /^(?:(?! -).)*\bcodex(?:\.js)?(?:\s+-\S+(?:\s+[^-\s]\S*)?)*\s+(?:exec|e|review)(?:\s|$)/;

/** An agent of the user, in a tmux session that yaco did not start. */
export interface UnmanagedAgent {
  handle: string;
  pane: string;
  pid: number;
  provider: string;
}

/** The agent that runs this hook, when it is one of the user: in a terminal UI, with its
 *  pane on the default tmux server, where yaco has its sessions, and no `@yaco off`. */
export function unmanagedAgent(env: NodeJS.ProcessEnv = process.env): UnmanagedAgent | null {
  const pane = env["TMUX_PANE"];
  if (!pane || env["CLAUDE_CODE_ENTRYPOINT"]?.startsWith("sdk")) return null;
  const processes = readProcesses();
  const distances = ancestorDistances(processes, process.pid);
  const ancestors = processes.filter(({ pid }) => distances.has(pid));
  if (!knowsAncestors(processes, distances) || isNested(ancestors)) return null;
  if (ancestors.some(({ args = "" }) => CODEX_APP_SERVER.test(args) || CODEX_EXEC.test(args))) return null;

  const providers = new Map(listProviders().map(({ executable, id }) => [executable as string, id]));
  const [agent] = ancestors
    .map(({ pid, args = "" }) => ({ pid, provider: providers.get(basename(args.split(" ")[0]!)) }))
    .filter(({ provider }) => provider !== undefined)
    .sort((a, b) => distances.get(a.pid)! - distances.get(b.pid)!);
  if (!agent) return null;
  const [, handle, panePid, isOut] = /^([^:]+):(\d+):(\d)$/.exec(askDefaultServer(pane)) ?? [];
  // A pane of another server can have the same id, but not a process above this one.
  if (!handle || !isValidSessionHandle(handle) || !distances.has(Number(panePid)) || isOut === "1") return null;
  return { handle, pane, pid: agent.pid, provider: agent.provider! };
}

function askDefaultServer(pane: string): string {
  try {
    return execFileSync("tmux", ["-L", "default", "display-message", "-p", "-t", pane, `#{session_name}:#{pane_pid}:${OPT_OUT_FORMAT}`], {
      encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000,
    }).trim();
  } catch {
    return "";
  }
}

/** The session that runs a command, at one moment: another one can take its handle later. */
export type CallingAgent = Pick<SessionState, "handle" | "createdAt"> | "unknown";

/** The agent that runs this process, or null for a person. It is `unknown` when no session
 *  of yaco holds it, and when an ancestor cannot be read: then a pane or an id can be
 *  those of the agent that started a Codex app-server. */
export function callingAgent(options: Pick<ResolveWhoamiOptions, "env" | "currentPid" | "states" | "processes"> = {}): CallingAgent | null {
  const { env = process.env, currentPid = process.pid, processes = readProcesses(), states = readStates() } = options;
  const distances = ancestorDistances(processes, currentPid);
  if (!knowsAncestors(processes, distances)) return "unknown";
  const match = resolveWhoamiMatch({ env, currentPid, processes, states });
  const session = states.find(({ handle }) => handle === match?.handle);
  if (session) return { handle: session.handle, createdAt: session.createdAt };
  const isAgent = sessionIdEnvKeys(false).some((key) => Boolean(env[key]?.trim()))
    || processes.some(({ pid, args }) => distances.has(pid) && CODEX_APP_SERVER.test(args ?? ""));
  return isAgent ? "unknown" : null;
}
