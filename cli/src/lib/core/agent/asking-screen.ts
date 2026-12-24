/** A dialog on the screen of a session that no hook reported: the hook did not run, or
 *  another event took its place.
 *  -> See: `doc/main/cli/prompts.md#a-dialog-without-a-hook`. */

import { clampNotice, setStatus, type SessionState } from "./model.ts";
import { readDialog } from "./providers/dialog.ts";
import { inputBoxOpen } from "./providers/input-box.ts";
import { asksPermission, readPermission } from "./providers/permission.ts";

/** What the dialog asks, "" when that is not known; null when there is no dialog. */
function readAsked(rawScreen: string, provider: string): { reason: "question" | "permission"; text: string } | null {
  if (inputBoxOpen(rawScreen, provider)) return null;
  const dialog = readDialog(rawScreen, provider);
  if (dialog) return { reason: "question", text: dialog.kind === "question" ? dialog.question.rows.join(" ") : "" };
  if (!asksPermission(rawScreen, provider)) return null;
  const shown = readPermission(rawScreen, provider)?.shown;
  return { reason: "permission", text: !shown ? "" : shown.kind === "command" ? shown.command.rows.join(" ") : shown.path };
}

/** The state as the lost hook would have left it, or null. It has no prompt record, so the
 *  answer is for Terminal. */
export function blockedOnScreen(state: SessionState, rawScreen: string): SessionState | null {
  const asked = readAsked(rawScreen, state.provider);
  if (!asked) return null;
  const blocked = { ...state };
  setStatus(blocked, "blocked", asked.reason);
  const notice = clampNotice(asked.text);
  if (notice) blocked.notice = notice;
  return blocked;
}
