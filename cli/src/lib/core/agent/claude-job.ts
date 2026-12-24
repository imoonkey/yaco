/** The background job that Claude moved the conversation of a pane to. Left at an empty
 *  prompt does that: a worker of `claude daemon` goes on under a new session id, and the
 *  process in the pane only shows it.
 *  -> See: `doc/main/cli/state-contract.md#a-conversation-in-the-background`. */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionState } from "./model.ts";
import { userHome } from "./providers/provider-home.ts";

export interface ClaudeJob {
  id: string;
  /** Of the conversation now: a `/clear` in the job changes it. */
  sessionId: string;
}

const JOB_ID = /^[0-9a-f]{8}$/;
const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function field(path: string, name: string, pattern: RegExp): string | null {
  try {
    const value = (JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown> | null)?.[name];
    return typeof value === "string" && pattern.test(value) ? value : null;
  } catch {
    return null; // Not there, or Claude writes it now.
  }
}

/** Null when the process in the pane has the conversation itself. */
export function claudeJobOf({ provider, pid }: Pick<SessionState, "provider" | "pid">): ClaudeJob | null {
  if (provider !== "claude" || pid <= 0) return null;
  const root = join(userHome(), ".claude");
  const id = field(join(root, "sessions", `${pid}.json`), "parkedJobId", JOB_ID);
  const sessionId = id && field(join(root, "jobs", id, "state.json"), "resumeSessionId", SESSION_ID);
  return id && sessionId ? { id, sessionId } : null;
}
