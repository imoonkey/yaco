/** A menu or panel of the TUI that no hook reports: it takes the keys, and the input box is away.
 * -> See: `doc/main/cli/providers.md#menus` */

import { stripAnsi } from "../model.ts";
import { readDialog } from "./dialog.ts";
import { hiddenDialog } from "./hidden-dialog.ts";
import { inputBoxOpen } from "./input-box.ts";
import { asksPermission, readPermission } from "./permission.ts";

export interface OpenMenu {
  /** Its own last rows say that Escape closes it. */
  closes: boolean;
}

/** "esc back" can lead to another menu. */
const ESC_CLOSES = /(?:^|[\s│])esc(?: to)? (?:close|cancel|dismiss & close)(?=\s*(?:[·│]|$))/;
const FOOTER_ROWS = 4;
/** A request in a shape that the readers do not know, or a login: Escape would refuse it. */
const ASKS = /do you (?:want|trust)|would you like|select login method|paste (?:the )?code|api key/i;
const CLAUDE_MENU_TOP = /^▔{3}/;

export function readMenu(rawScreen: string, providerId: string): OpenMenu | null {
  const lines = stripAnsi(rawScreen).split("\n").map((line) => line.trimEnd()).filter((line) => line !== "");
  if (lines.length === 0 || inputBoxOpen(rawScreen, providerId)) return null;
  const menu = lines.slice(Math.max(lines.findLastIndex((line) => CLAUDE_MENU_TOP.test(line)), 0));
  const asks = hiddenDialog(rawScreen, providerId) !== null || readDialog(rawScreen, providerId) !== null
    || asksPermission(rawScreen, providerId) || readPermission(rawScreen, providerId) !== null || ASKS.test(menu.join("\n"));
  return { closes: !asks && ESC_CLOSES.test(menu.slice(-FOOTER_ROWS).map((line) => line.trim()).join(" ")) };
}
