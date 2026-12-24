/** Where the log of each session is, live or ended, by its id alone: a file name says the
 *  id, so no log is opened. Reads the provider homes at each call. */

import { readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { userHome } from "./provider-home.ts";

export interface SessionLog {
  provider: string;
  sessionId: string;
  path: string;
}

function filesBelow(root: string): string[] {
  try {
    return readdirSync(root, { recursive: true }) as string[];
  } catch {
    return []; // The provider is not in use here.
  }
}

/** `rollout-<time>-<sessionId>[_<segmentId>].jsonl` */
const CODEX_LOG = /^rollout-[\dT-]{19}-([^_]+)(?:_.*)?\.jsonl$/;

function claudeLogs(): SessionLog[] {
  const root = join(userHome(), ".claude", "projects");
  // Deeper files are those of subagents.
  return filesBelow(root).filter((file) => /^[^/\\]+[/\\][^/\\]+\.jsonl$/.test(file))
    .map((file) => ({ provider: "claude", sessionId: basename(file, ".jsonl"), path: join(root, file) }));
}

function codexLogs(): SessionLog[] {
  const root = join(userHome(), ".codex", "sessions");
  return filesBelow(root).flatMap((file) => {
    const sessionId = CODEX_LOG.exec(basename(file))?.[1];
    return sessionId ? [{ provider: "codex", sessionId, path: join(root, file) }] : [];
  });
}

/** What a message reader needs. The folder of a Claude log is the encoded path of the
 *  session, which encodes to itself; Codex finds its log by the id. */
export const sourceOf = ({ provider, sessionId, path }: SessionLog, handle = sessionId) =>
  ({ handle, provider, sessionId, sessionPath: basename(dirname(path)) });

const changedAt = (path: string): number => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;

/** One log for each session id that starts with `prefix`: the one written last. */
export function sessionLogs(prefix = ""): Map<string, SessionLog> {
  const logs = new Map<string, SessionLog>();
  for (const log of [...claudeLogs(), ...codexLogs()]) {
    if (!log.sessionId.startsWith(prefix)) continue;
    const other = logs.get(log.sessionId);
    if (!other || changedAt(log.path) > changedAt(other.path)) logs.set(log.sessionId, log);
  }
  return logs;
}
