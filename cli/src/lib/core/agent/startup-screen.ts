/** A sign-in, a theme, an update notice: no hook tells of it and yaco presses no key there, so
 * the session is `blocked` with no `blockReason`. -> See:
 * `doc/main/cli/lifecycle.md#unknown-startup-screens` */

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

/** A text field of a dialog: it can hold an API key. */
const FIELD = /│.*│/g;
/** What can be a key, a token or a sign-in address. */
const SECRET = /\b(?:sk|pk|sess|gh[a-z]|xox[a-z])[-_]\S+|https?:\/\/\S+|(?=\S*\d)(?=\S*[a-z])\S{20,}/gi;

/** The text goes to the event log, to the push and to other agents, so it has no text fields and
 * no secrets. */
export const screenText = (rawScreen: string): string =>
  clampNotice(stripAnsi(rawScreen).replace(FIELD, " ").replace(DRAWING, " ").replace(SECRET, "[hidden]"), TEXT_MAX);

/** Each other block has a reason. */
export const isStartupBlock = ({ status, blockReason }: Pick<SessionState, "status" | "blockReason">): boolean =>
  status === "blocked" && blockReason === undefined;

/** Null for an input box, for work, and when it cannot be read; "" for an empty screen. */
function dialogText({ handle, provider }: SessionState): string | null {
  try {
    const raw = captureScreen(handle);
    const screen = stripAnsi(raw);
    return inputBoxOpen(raw, provider) || isIdle(screen) || showsBusy(screen) ? null : screen.trim() && (screenText(raw) || "[hidden]");
  } catch {
    return null;
  }
}

export function startupScreen(state: SessionState): string | null {
  const isBlock = isStartupBlock(state);
  if (!isBlock && state.status !== "starting") return null;
  const age = Date.now() - Date.parse(isBlock ? state.statusEnteredAt ?? state.createdAt : state.createdAt);
  if (!isBlock && !(age > STALL_MS)) return null;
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

/** Also writes the block. */
export function assertStarted(state: SessionState): void {
  const text = startupScreen(state);
  if (text === null) return;
  let isHeld = false;
  updateState(state, (current) => {
    isHeld = current.status === state.status && current.statusEnteredAt === state.statusEnteredAt; // Else a hook knows better.
    return isHeld && current.status === "starting" ? asStartupBlock(current, text) : null;
  });
  if (!isHeld) return;
  throw new CliError(ErrCode.CONFLICT, `session "${state.handle}" waits for its user at a startup screen; answer it in its terminal. It shows: ${text}`);
}
