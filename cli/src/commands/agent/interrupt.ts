import { assertInputOpen, inputTarget, withSendLock } from "../../lib/core/agent/guarded-input.ts";
import { validateName, type SessionState } from "../../lib/core/agent/model.ts";
import { readState } from "../../lib/core/agent/session-state.ts";
import { followStop, logEnd } from "../../lib/core/agent/stopped-turn.ts";
import { sendRawKeys } from "../../lib/core/agent/tmux.ts";

/** `ended`: the log proves that the turn is over, and the session is idle. */
export interface Interrupted { interrupted: boolean; ended: boolean }

/** The lock is held until the end of the turn is known, so that a send after it starts from idle. */
export async function interrupt(name: string): Promise<Interrupted> {
  validateName(name);
  const target = inputTarget(name);
  return withSendLock(name, "yaco agent interrupt", async () => {
    let state: SessionState;
    try {
      state = assertInputOpen(target, { accepts: ({ status }) => status === "processing" });
    } catch (error) {
      if (readState(name)?.status !== "processing") return { interrupted: false, ended: false };
      throw error;
    }
    const log = await logEnd(state);
    sendRawKeys(name, "Escape");
    return { interrupted: true, ended: log !== null && await followStop(target, log) };
  });
}
