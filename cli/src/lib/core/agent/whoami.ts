import { execFileSync } from "child_process";
import { listStateHandles, readState, resolveRenamedHandle } from "./session-state.ts";
import { listProviders } from "./providers/index.ts";
import { PENDING_SESSION_ID, type SessionState } from "./model.ts";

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

interface ResolveWhoamiOptions {
  /** The provider session id of a hook payload. */
  hookSessionId?: string;
  env?: Record<string, string | undefined>;
  currentPid?: number;
  states?: readonly SessionState[];
  processes?: readonly WhoamiProcessInfo[];
  tmuxSessionNameFromPane?: (pane: string) => string | null;
}

/** Session-id env vars carried inside a provider TUI, aggregated from every
 *  registered adapter so a new provider needs no edit here. In a Codex app-server
 *  only those of Codex: any other comes from the agent that started the server. */
function sessionIdEnvKeys(inAppServer: boolean): readonly string[] {
  return listProviders()
    .filter(({ id }) => !inAppServer || id === "codex")
    .flatMap((provider) => provider.sessionId.envKeys);
}

/** All sessions; one that is renamed during the read is there too. */
export function readStates(): SessionState[] {
  const states = new Map<string, SessionState>();
  for (const handle of listStateHandles()) {
    const state = readState(handle) ?? readState(resolveRenamedHandle(handle));
    if (state) states.set(state.handle, state);
  }
  return [...states.values()];
}

function defaultTmuxSessionNameFromPane(pane: string): string | null {
  try {
    const name = execFileSync(
      "tmux",
      ["display-message", "-p", "-t", pane, "#{session_name}"],
      { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], timeout: 5000 },
    ).trim();
    return name || null;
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

/** The live sessions that hold this provider session id, newest first. A crashed
 *  tombstone keeps its id after the thread is resumed under another handle. */
function sessionOwners(states: readonly SessionState[], sessionId: string): SessionState[] {
  return states
    .filter((state) => state.sessionId === sessionId && state.status !== "crashed")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Resolve the calling process to its session.
 *
 *  A hook payload names its session, so an owner of that id wins; of two owners
 *  (a thread resumed while it is open) the one in the calling pane, else the
 *  newest. An id that no session holds is a new one in the same pane (`/clear`,
 *  `/new`), and then the process identity decides: pane, session-id env, ancestor
 *  pid. Under a shared Codex app-server only the session id is evidence, and a
 *  hook whose ancestors cannot all be read counts as under one. */
export function resolveWhoamiMatch(options: ResolveWhoamiOptions = {}): WhoamiMatch | null {
  const env = options.env ?? process.env;
  const states = options.states ?? readStates();
  const byHandle = new Map(states.map((state) => [state.handle, state]));
  const paneHandle = (): string | null => {
    const pane = env["TMUX_PANE"];
    return pane ? (options.tmuxSessionNameFromPane ?? defaultTmuxSessionNameFromPane)(pane) : null;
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
      const inPane = ownProcess ? paneHandle() : null;
      const owner = owners.find(({ handle }) => handle === inPane) ?? owners[0]!;
      return { handle: owner.handle, source: "session-id" };
    }
    if (!ownProcess) return null;
  }

  const handle = inAppServer ? null : paneHandle();
  if (handle && byHandle.has(handle)) return { handle, source: "tmux-pane" };

  const sessionId = firstKnownSessionId(env, inAppServer);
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
