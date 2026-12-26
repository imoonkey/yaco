import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { assertInputOpen, inputTarget, withSendLock, type InputTarget } from "../../lib/core/agent/guarded-input.ts";
import { stripAnsi, validateName } from "../../lib/core/agent/model.ts";
import { showsBusy } from "../../lib/core/agent/providers/idle.ts";
import { readLastTurn } from "../../lib/core/agent/providers/last-turn.ts";
import { turnStateFromTranscript } from "../../lib/core/agent/providers/output.ts";
import { readState } from "../../lib/core/agent/session-state.ts";
import { stopTurn } from "../../lib/core/agent/stopped-turn.ts";
import { captureScreen, sendRawKeys } from "../../lib/core/agent/tmux.ts";
import { sleepSync } from "../../lib/core/sleep.ts";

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

/** The first paint of a message or a command that was just sent. */
const SECOND_LOOK_MS = 300;

/** The calls of a subagent in the background keep the session `processing` after the end of the turn, but
 * an Escape does not reach it. With a doubt the Stop goes out. */
async function assertStoppable({ handle }: InputTarget): Promise<void> {
  const isAlone = async () => {
    const state = readState(handle);
    if (state?.status !== "processing" || state.turn || state.compacting || state.beforeCompact) return false;
    const isOver = (await turnStateFromTranscript(state))?.status === "idle";
    return isOver && Boolean((await readLastTurn(state)).background?.agent) && !showsBusy(stripAnsi(captureScreen(handle)));
  };
  if (!await isAlone()) return;
  sleepSync(SECOND_LOOK_MS);
  if (await isAlone()) throw new CliError(ErrCode.CONFLICT, "only a subagent works in the background. To stop it, press Ctrl+X, then Ctrl+K, then both again, in the terminal");
}
