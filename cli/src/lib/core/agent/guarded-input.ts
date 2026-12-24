/** An Enter accepts an open dialog and an Escape denies it, and the state does not tell what is
 * open: when two subagents ask, the first answer makes the session `processing`. So each key
 * needs a look at the screen, under the lock that keeps other senders out. */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { yacoExecutable } from "../../../package-root.ts";
import { CliError, ErrCode } from "../errors.ts";
import { sleepSync } from "../sleep.ts";
import { withLock, withLockSync } from "../task/lock.ts";
import type { SessionState } from "./model.ts";
import { hasTypedInput, inputBoxOpen, inputImageMarks } from "./providers/input-box.ts";
import { readState, stateDir } from "./session-state.ts";
import { isStartupBlock, screenText } from "./startup-screen.ts";
import { captureScreen, hasSession, sendKeys } from "./tmux.ts";

/** A repaint can hide the box, and the TUI can still show the message before this one. */
const INPUT_WAIT_MS = 1500;
const INPUT_POLL_MS = 150;
/** Claude needs up to 9 s to read an image of 10 MB. */
const IMAGE_WAIT_MS = 20_000;
const SEND_LOCK_TIMEOUT_MS = 5000;
const QUEUE_POLL_MS = 500;
const QUEUE_TIMEOUT_MS = 5 * 60 * 1000;

const sendLockPath = (handle: string) => join(stateDir(), `.send-${handle}`);

/** `createdAt` tells the session from a later one of that name. */
export type InputTarget = Pick<SessionState, "handle" | "provider" | "createdAt">;

/** Take it before a wait for the send lock. */
export function inputTarget(handle: string): InputTarget {
  const state = readState(handle);
  if (!state) throw new CliError(ErrCode.NOT_FOUND, `Session "${handle}" not found`);
  return state;
}

/** One writer at a time over all processes: a look at the screen, a paste and an Enter are
 * several steps. */
export function withSendLock<T>(handle: string, command: string, fn: () => T): Promise<T> {
  return withLock(sendLockPath(handle), fn, { timeoutMs: SEND_LOCK_TIMEOUT_MS, command });
}

export function withSendLockSync<T>(handle: string, command: string, fn: () => T): T {
  return withLockSync(sendLockPath(handle), fn, { timeoutMs: SEND_LOCK_TIMEOUT_MS, command });
}

/** After an unknown startup screen no hook says that the box is open, so there only the screen
 * tells. */
export const takesText = (state: SessionState): boolean => state.status !== "blocked" || isStartupBlock(state);

function startupHint(state: SessionState, screen: string): string {
  const text = state.status === "starting" || isStartupBlock(state) ? screenText(screen) : "";
  return text && `. It shows: ${text}`;
}

export interface InputCheck {
  accepts(state: SessionState): boolean;
  /** Also refuse while the box holds typed text: a paste would join it. */
  empty?: boolean;
  /** Wait for so many image marks: before them Claude drops an Enter, and images get their places
   * in the order in which they are read. A dialog in this long wait ends it, also when it closes
   * again. */
  marks?: number;
  waitMs?: number;
}

/** Throws CONFLICT unless a key would go to the open input box of this same session. Call it
 * under the send lock, directly before the key. */
export function assertInputOpen(target: InputTarget, {
  accepts, empty = false, marks = 0, waitMs = marks > 0 ? IMAGE_WAIT_MS : INPUT_WAIT_MS,
}: InputCheck): SessionState {
  const deadline = Date.now() + waitMs;
  while (true) {
    const screen = captureScreen(target.handle);
    // After the screen: the hook of a dialog can come before its first paint.
    const state = readState(target.handle);
    if (state?.createdAt !== target.createdAt) {
      throw new CliError(ErrCode.CONFLICT, "the session ended or was replaced");
    }
    const open = inputBoxOpen(screen, target.provider);
    if (!accepts(state)) {
      throw new CliError(ErrCode.CONFLICT, `the session is ${state.status}; look at its terminal${open ? "" : startupHint(state, screen)}`);
    }
    const shown = inputImageMarks(screen, target.provider);
    // A draft of Codex that starts with blank lines reads as empty; its marks do not.
    const occupied = empty && (shown > 0 || hasTypedInput(screen, target.provider));
    if (open && !occupied && shown >= marks) return state;
    if (Date.now() >= deadline || (!open && marks > 0)) {
      throw new CliError(ErrCode.CONFLICT, !open
        ? `the terminal does not show its input box; a dialog can be open there${startupHint(state, screen)}`
        : occupied
          ? "the input box of the terminal holds unsent text; send or delete it there first"
          : "the agent did not take an image");
    }
    sleepSync(INPUT_POLL_MS);
  }
}

export type InputGatedSendResult = "sent" | "queued" | "timeout" | "missing";

const isRefusal = (error: unknown) =>
  error instanceof CliError && (error.code === ErrCode.CONFLICT || error.code === ErrCode.LOCK);

/** False when the box is occupied or not open, another sender is at work, or the session is gone. */
function trySlashCommand(target: InputTarget, text: string): boolean {
  try {
    withLockSync(sendLockPath(target.handle), () => {
      assertInputOpen(target, { accepts: takesText, empty: true, waitMs: 0 });
      sendKeys(target.handle, text, (pasted) => { assertInputOpen(target, { accepts: takesText, empty: !pasted }); });
    }, { timeoutMs: 0, command: "yaco agent slash command" });
    return true;
  } catch (error) {
    if (isRefusal(error) || !hasSession(target.handle)) return false;
    throw error;
  }
}

export function waitForInputEmptyThenSend(
  target: InputTarget,
  text: string,
  timeoutMs: number = QUEUE_TIMEOUT_MS,
): InputGatedSendResult {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!hasSession(target.handle) || readState(target.handle)?.createdAt !== target.createdAt) return "missing";
    if (trySlashCommand(target, text)) return "sent";
    sleepSync(QUEUE_POLL_MS);
  }
  return "timeout";
}

function queueInputEmptySend({ handle, provider, createdAt }: InputTarget, text: string): InputGatedSendResult {
  try {
    const child = spawn(
      yacoExecutable(),
      ["agent", "_send-when-input-empty", handle, provider, createdAt, text],
      { detached: true, stdio: "ignore", env: process.env },
    );
    child.on("error", () => {});
    child.unref();
    return "queued";
  } catch {
    return "timeout";
  }
}

/** Never into the text of the user or a dialog: until it can go, a detached helper waits. */
export function sendKeysWhenInputEmpty(target: InputTarget, text: string): InputGatedSendResult {
  if (!hasSession(target.handle)) return "missing";
  return trySlashCommand(target, text) ? "sent" : queueInputEmptySend(target, text);
}
