import { join } from "node:path";
import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { closePopup, hasTypedInput, imageMarks, inputImageMarks } from "../../lib/core/agent/providers/input-box.ts";
import { capturePane, hasSession, pasteText, sendKeys } from "../../lib/core/agent/tmux.ts";
import { readState, stateDir, writeState } from "../../lib/core/agent/session-state.ts";
import { validateName, setStatus, type SessionState } from "../../lib/core/agent/model.ts";
import { withLock } from "../../lib/core/task/lock.ts";
import { sleepSync } from "../../lib/core/sleep.ts";

/** The TUI can still show the message that was sent just before this one. */
const TYPED_INPUT_WAIT_MS = 1500;
const TYPED_INPUT_POLL_MS = 150;
const SEND_LOCK_TIMEOUT_MS = 5000;
/** Claude needs up to 9 s for an image of 10 MB. */
const IMAGE_WAIT_MS = 20_000;
const IMAGE_POLL_MS = 100;

const takesText = (state: SessionState | null) => state?.status === "idle" || state?.status === "processing";

export interface SendOptions {
  /** Refuse unless the session is `idle` or `processing`, so that the message never
   *  answers a dialog. Without it a message can answer a question. */
  ifReady?: boolean;
  /** Absolute paths of image files to attach after the text. Implies `ifReady`. */
  images?: readonly string[];
}

/** One sender at a time for each session, over all processes: the look at the input
 *  box, the paste and the Enter are several steps. */
export function sendExclusive(name: string, message: string, opts: SendOptions = {}): Promise<void> {
  validateName(name);
  return withLock(join(stateDir(), `.send-${name}`), () => send(name, message, opts), {
    timeoutMs: SEND_LOCK_TIMEOUT_MS,
    command: "yaco agent send",
  });
}

/** Refuse to send while the input box holds text that somebody typed: the paste
 *  would join it, and the Enter would submit both as one message. */
function assertNoTypedInput(name: string, providerId: string, withImages: boolean): void {
  const deadline = Date.now() + TYPED_INPUT_WAIT_MS;
  // A mark can be in a draft of Codex that reads as empty. It would count as an image.
  const isHeld = (pane: string) =>
    hasTypedInput(pane, providerId) || (withImages && inputImageMarks(pane, providerId) > 0);
  while (isHeld(capturePane(name, 80, true))) {
    if (Date.now() >= deadline) {
      throw new CliError(
        ErrCode.CONFLICT,
        "the input box of the terminal holds unsent text; send or delete it there first",
      );
    }
    sleepSync(TYPED_INPUT_POLL_MS);
  }
}

/** A TUI attaches the image of a path that is a paste of its own. It does so in its own
 *  time: it drops an Enter that comes before, and orders images by when they are ready. */
function attachImages(name: string, providerId: string, message: string, images: readonly string[]): void {
  const typed = imageMarks(message);
  const attached = () => inputImageMarks(capturePane(name, 80, true), providerId) - typed;
  images.forEach((path, i) => {
    pasteText(name, path);
    const deadline = Date.now() + IMAGE_WAIT_MS;
    while (attached() <= i) {
      if (Date.now() >= deadline) {
        throw new CliError(
          ErrCode.CONFLICT,
          "the agent did not take the image; the message can be in the input box of its terminal",
        );
      }
      sleepSync(IMAGE_POLL_MS);
    }
  });
}

export function send(name: string, message: string, { ifReady = false, images = [] }: SendOptions = {}): void {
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
  if (images.length > 0) ifReady = true;
  // A `blocked` or `starting` screen shows a dialog, whose rows look like input.
  if (state && takesText(state)) {
    assertNoTypedInput(name, state.provider, images.length > 0);
    // The look takes time, and Enter would accept a dialog that opened meanwhile.
    state = readState(name);
    ifReady = true;
    if (state) message = images.length > 0 ? `${message} ` : closePopup(message, state.provider);
  }
  if (ifReady && !takesText(state)) {
    throw new CliError(ErrCode.CONFLICT, `the session is ${state?.status ?? "gone"}; answer it in its terminal`);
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
    sendKeys(name, message, () => {
      if (state) attachImages(name, state.provider, message, images);
      const now = readState(name);
      if (ifReady && !takesText(now)) {
        throw new CliError(
          ErrCode.CONFLICT,
          `the session became ${now?.status ?? "gone"} during the send; the text can be in its terminal`,
        );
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
