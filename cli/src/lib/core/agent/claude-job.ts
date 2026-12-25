/** -> See: `doc/main/cli/state-contract.md#a-conversation-in-the-background` */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionState } from "./model.ts";
import { resolveClaudeLogPath } from "./providers/output.ts";
import { userHome } from "./providers/provider-home.ts";

export interface ClaudeJob {
  id: string;
  sessionId: string;
  movedFrom: string | null;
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

/** The user can open another conversation in the job, which keeps the id of the first. */
export const isMovedConversation = ({ id, sessionId }: ClaudeJob): boolean => sessionId.startsWith(id);

/** Claude makes the log of a conversation that it moved to its daemon with the first prompt
 *  there. Until then the one before the move shows the same conversation. */
export function claudeChatLog(
  session: Pick<SessionState, "provider" | "pid" | "sessionId" | "sessionPath">,
): string | null {
  const path = resolveClaudeLogPath(session);
  if (!path || existsSync(path)) return path;
  const job = claudeJobOf(session);
  if (!job?.movedFrom || job.sessionId !== session.sessionId || !isMovedConversation(job)) return path;
  return resolveClaudeLogPath({ ...session, sessionId: job.movedFrom });
}
