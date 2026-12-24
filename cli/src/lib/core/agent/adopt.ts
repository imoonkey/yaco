/** The state of an agent that the user started by hand in a tmux session of their own. */
import { isAbsolute } from "node:path";
import type { SessionState } from "./model.ts";
import { processStart } from "../task/lock.ts";
import { deleteState, hasEnded, readState, withStateLock, writeState } from "./session-state.ts";
import { unmanagedAgent } from "./whoami.ts";

/** Make the state for the agent that runs this hook, or return null when it is not one to
 *  manage or its tmux session has an agent already. The hook then gives it its status. */
export function adoptSession({ session_id: sessionId = "", cwd }: { session_id?: string; cwd?: string }): SessionState | null {
  const agent = unmanagedAgent();
  if (!agent) return null;
  const { handle, pane, pid, provider } = agent;
  return withStateLock(handle, () => {
    const held = readState(handle);
    // Two hooks can come at the same time.
    if (held && !hasEnded(held)) return held.pane === pane && held.sessionId === sessionId ? held : null;
    if (held) deleteState(handle);
    const createdAt = new Date().toISOString();
    const state: SessionState = {
      handle, provider, sessionPath: cwd && isAbsolute(cwd) ? cwd : process.cwd(), pid, sessionId,
      status: "starting", createdAt, statusEnteredAt: createdAt, spawnedBy: "user:terminal", pane,
      processStart: processStart(pid),
    };
    writeState(state);
    return state;
  });
}
