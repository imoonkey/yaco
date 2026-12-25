import { existsSync } from "node:fs";
import { claudeJobOf, isMovedConversation } from "../claude-job.ts";
import type { SessionState } from "../model.ts";
import { resolveClaudeLogPath } from "./output.ts";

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
