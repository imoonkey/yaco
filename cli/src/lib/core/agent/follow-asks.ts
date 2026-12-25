import { writePrivateJson } from "../replace-file.ts";
import { askFile, closeAsk, readAsks } from "./asks.ts";
import { claudeJobOf, isMovedConversation } from "./claude-job.ts";
import type { SessionState } from "./model.ts";

/** Claude gives a conversation that goes to the background another id. After a `/clear` it is
 * another conversation, and the questions stay behind. Call it before the state gets the new id: a move
 * that a crash stopped is then done again. */
export async function followAsks(state: SessionState): Promise<void> {
  const job = claudeJobOf(state);
  if (!job?.movedFrom || !isMovedConversation(job)) return;
  try {
    for (const ask of await readAsks(job.movedFrom)) {
      writePrivateJson(askFile(job.sessionId, ask.id), { ...ask, sessionId: job.sessionId });
      await closeAsk(ask.sessionId, ask.id, ask.at);
    }
  } catch (error) {
    console.error(`yaco: cannot move the questions of ${state.handle}: ${(error as Error).message}`);
  }
}
