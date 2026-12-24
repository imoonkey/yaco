/** A start that stops at a screen that yaco does not know: a sign-in, a theme, an update
 *  notice. No hook tells of it and yaco presses no key there, so the session is `blocked`
 *  with no `blockReason`, and the notice is what the screen shows.
 *  -> See: `doc/main/cli/lifecycle.md#unknown-startup-screens`. */

import { CliError, ErrCode } from "../errors.ts";
import { sleepSync } from "../sleep.ts";
import { clampNotice, setStatus, stripAnsi, type SessionState } from "./model.ts";
import { isIdle, showsBusy } from "./providers/idle.ts";
import { inputBoxOpen } from "./providers/input-box.ts";
import { updateState } from "./session-state.ts";
import { captureScreen } from "./tmux.ts";

/** A normal start takes a few seconds, and on a busy machine less than this. */
const STALL_MS = 60_000;
const EMPTY_STALL_MS = 5 * 60_000;
/** A repaint can hide the input box for a moment. */
const SECOND_LOOK_MS = 300;
const TEXT_MAX = 500;

const DRAWING = /[\u2500-\u259f\u2800-\u28ff]/g;

/** The words on a screen, without its lines and logos. */
export const screenText = (rawScreen: string): string =>
  clampNotice(stripAnsi(rawScreen).replace(DRAWING, " "), TEXT_MAX);

/** `blocked` at an unknown startup screen: each other block has a reason. */
export const isStartupBlock = ({ status, blockReason }: Pick<SessionState, "status" | "blockReason">): boolean =>
  status === "blocked" && blockReason === undefined;

/** The text of a screen that is no input box and no work. Null also when it cannot be read. */
function dialogText({ handle, provider }: SessionState): string | null {
  try {
    const raw = captureScreen(handle);
    const screen = stripAnsi(raw);
    return inputBoxOpen(raw, provider) || isIdle(screen) || showsBusy(screen) ? null : screenText(raw);
  } catch {
    return null;
  }
}

/** The text of the unknown screen that holds the start of this session now, or null. */
export function startupScreen(state: SessionState): string | null {
  const age = isStartupBlock(state) ? Infinity : state.status === "starting" ? Date.now() - Date.parse(state.createdAt) : 0;
  if (!(age > STALL_MS)) return null;
  const isHeld = (text: string | null) => text !== null && (text !== "" || age > EMPTY_STALL_MS);
  if (!isHeld(dialogText(state))) return null;
  sleepSync(SECOND_LOOK_MS);
  const text = dialogText(state);
  return isHeld(text) ? text || "The terminal is empty" : null;
}

export function asStartupBlock(state: SessionState, text: string): SessionState {
  const blocked = { ...state };
  setStatus(blocked, "blocked");
  blocked.notice = text;
  return blocked;
}

/** Throw when an unknown screen holds the start, and write the block. */
export function assertStarted(state: SessionState): void {
  const text = startupScreen(state);
  if (text === null) return;
  updateState(state, (current) => (current.status === "starting" ? asStartupBlock(current, text) : null));
  throw new CliError(ErrCode.CONFLICT, `session "${state.handle}" waits for its user at a startup screen; answer it in its terminal. It shows: ${text}`);
}
