/** Claude can hide an open dialog: its user reads further up in the fullscreen renderer, or opened
 * the transcript view. Then a text goes nowhere, or into the dialog without its Enter. */

import { stripAnsi } from "../model.ts";

const SCROLLED_UP = /Waiting for your answer(?: \(ctrl\+end\))? ↓\s*(?:\n─[^\n]*\s*)?$/;
const TRANSCRIPT = /\n {2}dialog waiting · Showing detailed[^\n]*\s*$/;

export function hiddenDialog(rawScreen: string, providerId: string): "scrolledUp" | "transcript" | null {
  if (providerId !== "claude") return null;
  const screen = stripAnsi(rawScreen);
  return SCROLLED_UP.test(screen) ? "scrolledUp" : TRANSCRIPT.test(screen) ? "transcript" : null;
}
