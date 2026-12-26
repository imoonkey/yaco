import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { runsSubagent } from "../../lib/core/agent/background-store.ts";
import { assertInputOpen, inputTarget, withSendLock, type InputTarget } from "../../lib/core/agent/guarded-input.ts";
import { stripAnsi, validateName } from "../../lib/core/agent/model.ts";
import { showsBusy } from "../../lib/core/agent/providers/idle.ts";
import { turnStateFromTranscript } from "../../lib/core/agent/providers/output.ts";
import { readState } from "../../lib/core/agent/session-state.ts";
import { stopTurn } from "../../lib/core/agent/stopped-turn.ts";
import { captureScreen, sendRawKeys } from "../../lib/core/agent/tmux.ts";

/** `ended`: the log proves that the turn is over, and the session is idle. */
export interface Interrupted { interrupted: boolean; ended: boolean }

/** The lock is held until the end of the turn is known, so that a send after it starts from idle. */
export async function interrupt(name: string): Promise<Interrupted> {
  validateName(name);
  const target = inputTarget(name);
  return withSendLock(name, "yaco agent interrupt", async () => {
    try {
      await assertStoppable(target);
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

/** Its calls keep the session `processing` after the end of the turn, but an Escape does not reach it. */
async function assertStoppable({ handle }: InputTarget): Promise<void> {
  const state = readState(handle);
  if (state?.status !== "processing" || state.turn || !runsSubagent(state)) return;
  if ((await turnStateFromTranscript(state))?.status !== "idle" || showsBusy(stripAnsi(captureScreen(handle)))) return;
  throw new CliError(ErrCode.CONFLICT, "only a subagent works in the background. To stop it, press Ctrl+X and Ctrl+K, two times, in the terminal");
}
