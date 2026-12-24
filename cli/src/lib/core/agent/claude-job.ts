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
  /** Of the conversation now: a `/clear` or `/resume` in the job changes it. */
  sessionId: string;
  /** The conversation that the process in the pane had before the move. */
  movedFrom: string | null;
  /** When Claude moved the conversation, in ms. The new log starts with a copy of older records. */
  movedAt: number;
}

const JOB_ID = /^[0-9a-f]{8}$/;
const TIME = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/;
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
  const paneRecord = join(root, "sessions", `${pid}.json`);
  const id = field(paneRecord, "parkedJobId", JOB_ID);
  if (!id) return null;
  const job = join(root, "jobs", id, "state.json");
  const sessionId = field(job, "resumeSessionId", SESSION_ID);
  const createdAt = field(job, "createdAt", TIME);
  return sessionId && createdAt ? { id, sessionId, movedFrom: field(paneRecord, "sessionId", SESSION_ID), movedAt: Date.parse(createdAt) } : null;
}

/** The conversation that Claude moved, and not another one that the user opened in the job:
 *  the job has its name from the id of the first. */
export const isMovedConversation = ({ id, sessionId }: ClaudeJob): boolean => sessionId.startsWith(id);
