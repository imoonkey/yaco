import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { hasTypedInput } from "../../lib/core/agent/providers/input-box.ts";
import { capturePane, sendKeys, hasSession } from "../../lib/core/agent/tmux.ts";
import { readState, writeState } from "../../lib/core/agent/session-state.ts";
import { validateName, setStatus } from "../../lib/core/agent/model.ts";
import { sleepSync } from "../../lib/core/sleep.ts";

/** The TUI can still show the message that was sent just before this one. */
const TYPED_INPUT_WAIT_MS = 1500;
const TYPED_INPUT_POLL_MS = 150;

/** Refuse to send while the input box holds text that somebody typed: the paste
 *  would join it, and the Enter would submit both as one message. */
function assertNoTypedInput(name: string, providerId: string): void {
  const deadline = Date.now() + TYPED_INPUT_WAIT_MS;
  while (hasTypedInput(capturePane(name, 80, true), providerId)) {
    if (Date.now() >= deadline) {
      throw new CliError(
        ErrCode.CONFLICT,
        "the input box of the terminal holds unsent text; send or delete it there first",
      );
    }
    sleepSync(TYPED_INPUT_POLL_MS);
  }
}

export function send(name: string, message: string): void {
  validateName(name);
  if (!hasSession(name)) {
    throw new Error(`Session "${name}" not found`);
  }

  // Write optimistic processing hint so list/status don't show a pre-send idle
  // buffer. Hook is still the authority and will overwrite. Sending text also
  // *answers* a pending question, so blocked(question) flips to processing and
  // its blockReason clears. It must NOT touch blocked(permission) or
  // blocked(trust): sending text neither grants a permission nor approves a
  // trust screen, so flipping those would hide a real "needs you" state — they
  // clear only via a real hook / startup transition.
  const state = readState(name);
  // A `blocked` or `starting` screen shows a dialog, whose rows look like input.
  if (state?.status === "idle" || state?.status === "processing") {
    assertNoTypedInput(name, state.provider);
  }
  const previousStatus = state?.status;
  const previousReason = state?.blockReason;
  const createdAt = state?.createdAt;
  let didWriteOptimisticHint = false;
  const answersQuestion = state?.status === "blocked" && state.blockReason === "question";
  if (state && (state.status === "idle" || answersQuestion)) {
    setStatus(state, "processing");
    writeState(state);
    didWriteOptimisticHint = true;
  }

  try {
    sendKeys(name, message);
  } catch (error) {
    // Revert optimistic hint on failure — but only if we actually wrote one,
    // the session is still alive, and the state file still belongs to the same
    // session (createdAt match). This prevents overwriting newer state (e.g.
    // reverting to 'starting' when called during startup).
    if (didWriteOptimisticHint && previousStatus) {
      const current = readState(name);
      if (current && current.createdAt === createdAt && hasSession(name)) {
        setStatus(current, previousStatus, previousReason);
        writeState(current);
      }
    }
    throw error;
  }
}
