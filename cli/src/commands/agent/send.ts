import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { assertInputOpen, inputTarget, withSendLock, type InputTarget } from "../../lib/core/agent/guarded-input.ts";
import { closePopup, imageMarks } from "../../lib/core/agent/providers/input-box.ts";
import { sendKeys, hasSession } from "../../lib/core/agent/tmux.ts";
import { readState, writeState } from "../../lib/core/agent/session-state.ts";
import { validateName, setStatus, type SessionState, type SessionStatus } from "../../lib/core/agent/model.ts";

export interface SendOptions {
  /** Refuse unless the session is `idle` or `processing`, so that the message never
   *  answers a dialog. Without it a message can answer a question. */
  ifReady?: boolean;
  /** Absolute paths of image files to attach after the text. Implies `ifReady`. */
  images?: readonly string[];
}

const isReady = (status: SessionStatus) => status === "idle" || status === "processing";
const isNotBlocked = (status: SessionStatus) => status !== "blocked";

export async function sendExclusive(name: string, message: string, opts: SendOptions = {}): Promise<void> {
  validateName(name);
  const target = inputTarget(name);
  return withSendLock(name, "yaco agent send", () => send(target, message, opts));
}

/** Send under the lock that the caller holds. */
export function send(target: InputTarget, message: string, { ifReady = false, images = [] }: SendOptions = {}): void {
  const name = target.handle;
  if (!hasSession(name)) {
    throw new Error(`Session "${name}" not found`);
  }

  // Only a plain send to a `blocked` session goes to a dialog: that is its purpose.
  const now = readState(name);
  const mustBeReady = ifReady || images.length > 0;
  const answers = !mustBeReady && now?.status === "blocked" && now.createdAt === target.createdAt;
  const accepts = mustBeReady ? isReady : isNotBlocked;
  const before = answers ? now : assertInputOpen(target, { accepts, empty: true });

  // A space keeps the first path from the last word, and closes a popup too.
  const text = images.length > 0 ? `${message} ` : answers ? message : closePopup(message, target.provider);
  const typedMarks = imageMarks(message);
  const hint = writeProcessingHint(before);
  try {
    sendKeys(name, text, (pasted, attached) => {
      if (answers) return;
      try {
        assertInputOpen(target, { accepts, empty: !pasted, marks: attached > 0 ? typedMarks + attached : 0 });
      } catch (error) {
        if (!pasted || !(error instanceof CliError)) throw error;
        throw new CliError(error.code, `${error.message}. Not sent: the text can be in the terminal`);
      }
    }, images);
  } catch (error) {
    if (hint) revertHint(before, hint);
    throw error;
  }
}

/** Write an optimistic `processing`, so that list/status show no pre-send idle buffer; the
 *  hook is still the authority and overwrites it. Text also *answers* a question, so that
 *  block clears. It grants no permission and approves no trust screen, so those stay:
 *  a flip would hide a real "needs you" state. */
function writeProcessingHint(before: SessionState): SessionState | null {
  if (before.status !== "idle" && before.blockReason !== "question") return null;
  const hint = { ...before };
  setStatus(hint, "processing");
  writeState(hint);
  return hint;
}

/** Take the hint back, unless the session or a hook wrote a newer status meanwhile. */
function revertHint(before: SessionState, hint: SessionState): void {
  if (!hasSession(hint.handle)) return;
  const current = readState(hint.handle); // Last: a hook can write while tmux answers.
  if (current?.createdAt !== hint.createdAt || current.statusEnteredAt !== hint.statusEnteredAt) return;
  const { status, statusEnteredAt, blockReason, idleReason, notice } = before;
  writeState({ ...current, status, statusEnteredAt, blockReason, idleReason, notice });
}
