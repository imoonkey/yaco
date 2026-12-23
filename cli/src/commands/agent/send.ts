import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { assertInputOpen, withSendLock } from "../../lib/core/agent/guarded-input.ts";
import { sendKeys, hasSession } from "../../lib/core/agent/tmux.ts";
import { readState, writeState } from "../../lib/core/agent/session-state.ts";
import { validateName, setStatus, type SessionStatus } from "../../lib/core/agent/model.ts";

const takesText = (status?: SessionStatus) => status === "idle" || status === "processing";

export interface SendOptions {
  /** Refuse unless the session is `idle` or `processing`, so that the message never
   *  answers a dialog. Without it a message can answer a question. */
  ifReady?: boolean;
}

export function sendExclusive(name: string, message: string, opts: SendOptions = {}): Promise<void> {
  validateName(name);
  return withSendLock(name, "yaco agent send", () => send(name, message, opts));
}

export function send(name: string, message: string, { ifReady = false }: SendOptions = {}): void {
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
  let state = readState(name);
  // A `blocked` or `starting` screen can show a dialog that this message answers.
  const guarded = ifReady || takesText(state?.status);
  const target = state;
  if (guarded) {
    if (!target || !takesText(target.status)) {
      throw new CliError(ErrCode.CONFLICT, `the session is ${target?.status ?? "gone"}; answer it in its terminal`);
    }
    assertInputOpen(target, { accepts: takesText, empty: true });
    state = readState(name);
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
    sendKeys(name, message, (pasted) => {
      if (!guarded || !target) return;
      try {
        assertInputOpen(target, { accepts: takesText });
      } catch (error) {
        if (!pasted || !(error instanceof CliError)) throw error;
        throw new CliError(error.code, `${error.message}. Not sent: the text can be in the terminal`);
      }
    });
  } catch (error) {
    // Revert optimistic hint on failure — but only if we actually wrote one,
    // the session is still alive, and the state file still belongs to the same
    // session (createdAt match) with that hint in it. This prevents overwriting
    // newer state (e.g. a dialog that opened, or 'starting' during startup).
    if (didWriteOptimisticHint && previousStatus) {
      const current = readState(name);
      if (current?.status === "processing" && current.createdAt === createdAt && hasSession(name)) {
        setStatus(current, previousStatus, previousReason);
        writeState(current);
      }
    }
    throw error;
  }
}
