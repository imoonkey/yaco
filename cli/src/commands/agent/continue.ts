/** -> See: `doc/main/cli/state-contract.md#yaco-agent-continue` */

import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { inputTarget, withSendLock } from "../../lib/core/agent/guarded-input.ts";
import { validateName, type SessionState } from "../../lib/core/agent/model.ts";
import { limitMenuOpen } from "../../lib/core/agent/providers/limit-menu.ts";
import { readState, readStates } from "../../lib/core/agent/session-state.ts";
import { captureScreen, sendRawKeys } from "../../lib/core/agent/tmux.ts";
import type { CallingAgent } from "../../lib/core/agent/whoami.ts";
import { assertMayAnswer, send, sender } from "./send.ts";

const MESSAGE = "The usage limit stopped you, and it can be over now. Continue where you stopped.";
/** Not the user: the answer still belongs to their last message. */
const YACO: CallingAgent = { handle: "yaco", createdAt: "" };

/** After the menu, Claude starts by itself when results of its background work wait. */
const OWN_START_MS = 2000;

const isStopped = (state: SessionState | null): state is SessionState => state?.status === "idle" && state.idleReason === "limit";

export interface ContinueResult {
  continued: string[];
  failed: { handle: string; error: string }[];
}

function closeMenu(state: SessionState): Promise<void> {
  return withSendLock(state.handle, "yaco agent continue", () => {
    const now = readState(state.handle);
    if (now?.createdAt !== state.createdAt) throw new CliError(ErrCode.CONFLICT, "the session ended or was replaced");
    if (isStopped(now) && limitMenuOpen(captureScreen(state.handle))) sendRawKeys(state.handle, "Escape");
  });
}

function sendContinue(state: SessionState, from: CallingAgent): Promise<void> {
  const target = { handle: state.handle, provider: state.provider, createdAt: state.createdAt };
  return withSendLock(state.handle, "yaco agent continue", () => {
    if (!isStopped(readState(state.handle))) return; // It went on by itself.
    send(target, MESSAGE, { ifReady: true, from });
  });
}

function stoppedSession(name: string, from: CallingAgent | null): SessionState {
  validateName(name);
  inputTarget(name);
  const state = readState(name);
  if (!isStopped(state)) throw new CliError(ErrCode.CONFLICT, `"${name}" did not stop at its usage limit`);
  assertMayAnswer(from, state);
  return state;
}

/** Without names: each stopped session of the machine, which only the user may do. */
export async function continueStopped(names: readonly string[]): Promise<ContinueResult> {
  const from = sender();
  if (names.length === 0 && from !== null) {
    throw new CliError(ErrCode.CONFLICT, "only the user can continue all sessions; an agent names its own children");
  }
  const states = names.length === 0 ? readStates().filter(isStopped) : [...new Set(names)].map((name) => stoppedSession(name, from));

  const failed: ContinueResult["failed"] = [];
  const each = async (step: (state: SessionState) => Promise<void>): Promise<void> => {
    for (const state of states) {
      if (failed.some(({ handle }) => handle === state.handle)) continue;
      try {
        await step(state);
      } catch (error) {
        failed.push({ handle: state.handle, error: (error as Error).message });
      }
    }
  };
  await each(closeMenu);
  if (states.length > 0) await new Promise((resolve) => setTimeout(resolve, OWN_START_MS));
  await each((state) => sendContinue(state, from ?? YACO));
  return { continued: states.map(({ handle }) => handle).filter((name) => !failed.some(({ handle }) => handle === name)), failed };
}
