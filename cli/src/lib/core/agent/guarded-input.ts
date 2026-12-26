/** An Enter accepts an open dialog and an Escape denies it, and the state does not tell what is
 * open: when two subagents ask, the first answer makes the session `processing`. So each key
 * needs a look at the screen, under the lock that keeps other senders out. */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { yacoExecutable } from "../../../package-root.ts";
import { CliError, ErrCode } from "../errors.ts";
import { sleepSync } from "../sleep.ts";
import { withLock, withLockSync } from "../task/lock.ts";
import { stripAnsi, type SessionState } from "./model.ts";
import { hasTypedInput, inputBoxOpen, inputImageMarks, rowsOfOwnText, showsDraft } from "./providers/input-box.ts";
import { readState, stateMissing, stateDir } from "./session-state.ts";
import { isStartupBlock, screenText } from "./startup-screen.ts";
import { captureScreen, hasSession, sendKeys, sendRawKeys } from "./tmux.ts";

/** A repaint can hide the box, and the TUI can still show the message before this one. */
const INPUT_WAIT_MS = 1500;
const INPUT_POLL_MS = 150;
/** A paste shows after 15 to 60 ms; a TUI that is busy can need seconds. */
const DRAFT_WAIT_MS = 10_000;
const DRAFT_POLL_MS = 15;
const DRAFT_SOON_MS = 500;
const SUBMIT_WAIT_MS = 5000;
/** Claude needs up to 9 s to read an image of 10 MB. */
const IMAGE_WAIT_MS = 20_000;
/** Longer than the longest single wait of a sender that holds the lock. */
const SEND_LOCK_TIMEOUT_MS = 30_000;
const QUEUE_POLL_MS = 500;
const QUEUE_TIMEOUT_MS = 5 * 60 * 1000;

const sendLockPath = (handle: string) => join(stateDir(), `.send-${handle}`);

export type InputTarget = Pick<SessionState, "handle" | "provider" | "createdAt">;

/** Take it before a wait for the send lock. */
export function inputTarget(handle: string): InputTarget {
  const state = readState(handle);
  if (!state) throw stateMissing(handle);
  return state;
}

/** Its state now, when it is still the same session. */
export function readSame({ handle, createdAt }: InputTarget): SessionState {
  const state = readState(handle);
  if (state?.createdAt !== createdAt) throw new CliError(ErrCode.CONFLICT, "the session ended or was replaced");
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
  /** All that is pasted so far; "" when the box must be empty. Claude reads keys faster than it
   * takes a paste in: an Enter or a paste that comes too early overtakes the text. */
  typed?: string;
  /** Wait for so many image marks: before them Claude drops an Enter, and images get their places
   * in the order in which they are read. A dialog in this long wait ends it, also when it closes
   * again. */
  marks?: number;
  waitMs?: number;
  /** The first look, when the caller has it already. */
  screen?: string;
}

const draftPoll = (start: number) => (Date.now() - start < DRAFT_SOON_MS ? DRAFT_POLL_MS : INPUT_POLL_MS);

export function assertInputOpen(target: InputTarget, {
  accepts, typed, marks = 0, waitMs = marks > 0 ? IMAGE_WAIT_MS : typed ? DRAFT_WAIT_MS : INPUT_WAIT_MS, screen: firstLook,
}: InputCheck): SessionState {
  const start = Date.now();
  const deadline = start + waitMs;
  let screen = firstLook ?? captureScreen(target.handle);
  while (true) {
    // After the screen: the hook of a dialog can come before its first paint.
    const state = readSame(target);
    const shows = marks === 0 && Boolean(typed) && showsDraft(screen, target.provider, typed!);
    const landed = shows || marks > 0 || !typed?.trim();
    // A draft that fills a short pane hides the rule that tells the box.
    const open = inputBoxOpen(screen, target.provider) || shows;
    if (!accepts(state)) {
      throw new CliError(ErrCode.CONFLICT, `the session is ${state.status}; look at its terminal${open ? "" : startupHint(state, screen)}`);
    }
    const shown = inputImageMarks(screen, target.provider);
    // A draft of Codex that starts with blank lines reads as empty; its marks do not.
    const occupied = typed === "" && (shown > 0 || hasTypedInput(screen, target.provider));
    if (open && landed && !occupied && shown >= marks) return state;
    if (Date.now() >= deadline || (!open && marks > 0)) {
      throw new CliError(ErrCode.CONFLICT, !open
        ? `the terminal does not show its input box; a dialog can be open there${startupHint(state, screen)}`
        : occupied
          ? "the input box of the terminal holds unsent text; send or delete it there first"
          : landed ? "the agent did not take an image" : "the input box does not show the whole text");
    }
    sleepSync(landed ? INPUT_POLL_MS : draftPoll(start));
    screen = captureScreen(target.handle);
  }
}

/** Codex says so and puts the text back into its box, where it would stop each later message. */
export function assertKnown(target: InputTarget, text: string, screen: string): void {
  const command = /^\/\S+/.exec(text)?.[0];
  if (!command || !stripAnsi(screen).includes(`Unrecognized command '${command}'`)) return;
  if (!rowsOfOwnText(screen, target.provider, text)) return;
  const isGone = withdraw(target, text);
  throw new CliError(ErrCode.CONFLICT, `the agent does not know the command ${command}${isGone ? "" : "; its text is still in the terminal"}`);
}

/** After the Enter. A box that is gone also took it: the text can be a command that opens a view. */
export function assertSubmitted(target: InputTarget, text: string, marks = 0): void {
  const start = Date.now();
  while (hasSession(target.handle)) {
    const screen = captureScreen(target.handle);
    const held = marks > 0 ? inputImageMarks(screen, target.provider) >= marks : showsDraft(screen, target.provider, text);
    if (!held) return;
    assertKnown(target, text, screen);
    if (Date.now() - start >= SUBMIT_WAIT_MS) throw new CliError(ErrCode.CONFLICT, "the agent did not take the Enter: the text is still in its input box");
    sleepSync(draftPoll(start));
  }
}

const WITHDRAW_MS = 5000;
const MAX_STEPS = 20;

/** Take back a text that was pasted into an empty box and not sent. False when the box holds
 * something else, a dialog comes, or it never showed the text: a busy TUI can still paint it.
 * `isShown`: the caller has just seen all of it there, so a tall box can show a part from anywhere. */
export function withdraw(target: InputTarget, text: string, isShown = false): boolean {
  const deadline = Date.now() + WITHDRAW_MS;
  for (let seen = isShown; hasSession(target.handle) && Date.now() < deadline; seen = true) {
    const rows = rowsOfOwnText(captureScreen(target.handle), target.provider, text, seen);
    // After the screen: the hook of a dialog can come before its first paint.
    const state = readState(target.handle);
    if (rows === null || state?.createdAt !== target.createdAt || state.status === "blocked") return false;
    if (rows === 0) return seen;
    // A row and its line break need a key each. Codex puts the cursor at the start of a text that it gives back.
    const steps = isShown ? Math.min(2 * rows - 1, MAX_STEPS) : 1;
    sendRawKeys(target.handle, ...Array.from({ length: steps }, () => ["C-e", "C-u"]).flat());
    sleepSync(DRAFT_POLL_MS * 2);
  }
  return false;
}

/** The error of a text that was pasted and not sent. `canGo`: the box holds nothing but this text. */
export function unsent(target: InputTarget, text: string, error: CliError, canGo = true): CliError {
  const isGone = canGo && withdraw(target, text);
  return new CliError(error.code, `${error.message}. ${isGone ? "Not sent" : "Not sent: the text can be in the terminal"}`);
}

export type InputGatedSendResult = "sent" | "queued" | "timeout" | "missing";

const isRefusal = (error: unknown) =>
  error instanceof CliError && (error.code === ErrCode.CONFLICT || error.code === ErrCode.LOCK);

function trySlashCommand(target: InputTarget, text: string): boolean {
  try {
    withLockSync(sendLockPath(target.handle), () => {
      assertInputOpen(target, { accepts: takesText, typed: "", waitMs: 0 });
      sendKeys(target.handle, text, (typed, _images, screen) => { assertInputOpen(target, { accepts: takesText, typed, screen }); });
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

export function sendKeysWhenInputEmpty(target: InputTarget, text: string): InputGatedSendResult {
  if (!hasSession(target.handle)) return "missing";
  return trySlashCommand(target, text) ? "sent" : queueInputEmptySend(target, text);
}
