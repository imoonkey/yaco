/** Where the logs of each session are, live or ended, by its id alone: a file name says the
 *  id, so no log is opened. Reads the provider homes at each call. */

import { readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { userHome } from "./provider-home.ts";

export interface SessionLogs {
  provider: string;
  sessionId: string;
  /** The oldest first. The last one is the log that the session writes to now. */
  paths: string[];
}

function filesBelow(root: string): string[] {
  try {
    return readdirSync(root, { recursive: true }) as string[];
  } catch {
    return []; // The provider is not in use here.
  }
}

const changedAt = (path: string): number => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;

interface LogHome {
  provider: string;
  root: string;
  /** The session id in a path below `root`. */
  idOf(file: string): string | undefined;
  inOrder(a: string, b: string): number;
}

const homes = (): LogHome[] => [
  {
    provider: "claude", root: join(userHome(), ".claude", "projects"),
    // Deeper files are those of subagents.
    idOf: (file) => /^[^/\\]+[/\\]([^/\\]+)\.jsonl$/.exec(file)?.[1],
    // A session resumed in another folder has a log in each.
    inOrder: (a, b) => changedAt(a) - changedAt(b),
  },
  {
    provider: "codex", root: join(userHome(), ".codex", "sessions"),
    // `rollout-<time>-<sessionId>[_<segmentId>].jsonl`: a rewind starts a new one.
    idOf: (file) => /^rollout-[\dT-]{19}-([^_]+)(?:_.*)?\.jsonl$/.exec(basename(file))?.[1],
    inOrder: (a, b) => (a < b ? -1 : 1),
  },
];

/** The logs of each session with an id that starts with `prefix`. */
export function sessionLogs(prefix = ""): Map<string, SessionLogs> {
  const all = new Map<string, SessionLogs>();
  for (const { provider, root, idOf, inOrder } of homes()) {
    const own = new Map<string, SessionLogs>();
    for (const file of filesBelow(root)) {
      const sessionId = idOf(file);
      if (!sessionId?.startsWith(prefix)) continue;
      const logs = own.get(sessionId) ?? { provider, sessionId, paths: [] };
      logs.paths.push(join(root, file));
      own.set(sessionId, logs);
    }
    for (const logs of own.values()) all.set(logs.sessionId, { ...logs, paths: logs.paths.sort(inOrder) });
  }
  return all;
}

/** What a message reader needs. The folder of a Claude log is the encoded path of the
 *  session, which encodes to itself; Codex finds its log by the id. */
export const sourceOf = ({ provider, sessionId, paths }: SessionLogs, handle = sessionId) =>
  ({ handle, provider, sessionId, sessionPath: basename(dirname(paths.at(-1)!)) });
