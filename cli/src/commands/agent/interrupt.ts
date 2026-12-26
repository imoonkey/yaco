import { assertInputOpen, inputTarget, withSendLock } from "../../lib/core/agent/guarded-input.ts";
import { validateName } from "../../lib/core/agent/model.ts";
import { readState } from "../../lib/core/agent/session-state.ts";
import { stopTurn } from "../../lib/core/agent/stopped-turn.ts";
import { sendRawKeys } from "../../lib/core/agent/tmux.ts";

/** `ended`: the log proves that the turn is over, and the session is idle. */
export interface Interrupted { interrupted: boolean; ended: boolean }

/** The lock is held until the end of the turn is known, so that a send after it starts from idle. */
export async function interrupt(name: string): Promise<Interrupted> {
  validateName(name);
  const target = inputTarget(name);
  return withSendLock(name, "yaco agent interrupt", async () => {
    try {
      const ended = await stopTurn(target, () => {
        assertInputOpen(target, { accepts: ({ status }) => status === "processing" });
        sendRawKeys(name, "Escape");
      });
      return { interrupted: true, ended };
    } catch (error) {
      if (readState(name)?.status !== "processing") return { interrupted: false, ended: false };
      throw error;
    }
  });
}
