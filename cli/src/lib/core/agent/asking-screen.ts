/** -> See: `doc/main/cli/prompts.md#a-dialog-without-a-hook` */

import { clampNotice, setStatus, type SessionState } from "./model.ts";
import { readDialog } from "./providers/dialog.ts";
import { inputBoxOpen } from "./providers/input-box.ts";
import { asksPermission, readPermission, type PermissionDialog } from "./providers/permission.ts";

function readAsked(rawScreen: string, provider: string): { reason: "question" | "permission"; text: string } | null {
  if (inputBoxOpen(rawScreen, provider)) return null;
  const dialog = readDialog(rawScreen, provider);
  if (dialog) return { reason: "question", text: dialog.kind === "question" ? dialog.question.rows.join(" ") : "" };
  if (!asksPermission(rawScreen, provider)) return null;
  const shown = readPermission(rawScreen, provider)?.shown;
  return { reason: "permission", text: shown ? subjectOf(shown) : "" };
}

function subjectOf(shown: PermissionDialog["shown"]): string {
  switch (shown.kind) {
    case "command": return shown.command.rows.join(" ");
    case "patch": return shown.files.map(({ rows }) => rows.join("").replace(/^Destination: ?/, "")).join(", ");
    case "write": case "edit": return shown.path;
    default: return "";
  }
}

export function blockedOnScreen(state: SessionState, rawScreen: string): SessionState | null {
  const asked = readAsked(rawScreen, state.provider);
  if (!asked) return null;
  const blocked = { ...state };
  setStatus(blocked, "blocked", asked.reason);
  const notice = clampNotice(asked.text);
  if (notice) blocked.notice = notice;
  return blocked;
}
