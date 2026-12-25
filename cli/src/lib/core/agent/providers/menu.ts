/** A menu or panel of the TUI that no hook reports: it takes the keys, and the input box is away.
 * -> See: `doc/main/cli/providers.md#menus` */

import { stripAnsi } from "../model.ts";
import { readDialog } from "./dialog.ts";
import { hiddenDialog } from "./hidden-dialog.ts";
import { inputBoxOpen } from "./input-box.ts";
import { asksPermission, readPermission } from "./permission.ts";

export interface OpenMenu {
  /** Its last rows say that Escape closes it. */
  closes: boolean;
}

/** "esc to cancel" is not enough: requests and logins say it, also those that have no hook. "esc back"
 * can lead to another menu. */
const ESC_CLOSES = /(?:^|[\s│])esc(?: to| dismiss &)? close(?=\s*(?:[·│]|$))/;
const FOOTER_ROWS = 4;

export function readMenu(rawScreen: string, providerId: string): OpenMenu | null {
  const lines = stripAnsi(rawScreen).split("\n").map((line) => line.trim()).filter((line) => line !== "");
  if (lines.length === 0 || inputBoxOpen(rawScreen, providerId)) return null;
  const asks = hiddenDialog(rawScreen, providerId) !== null || readDialog(rawScreen, providerId) !== null
    || asksPermission(rawScreen, providerId) || readPermission(rawScreen, providerId) !== null;
  return { closes: !asks && ESC_CLOSES.test(lines.slice(-FOOTER_ROWS).join(" ")) };
}
