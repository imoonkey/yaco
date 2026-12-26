import { linesAboveInput } from "./input-box.ts";

const COUNT = /(?:^|·)[ \t]*(\d+) background terminals? running/;
const CUT_COUNT = /^\s*\d+ b[a-z ]*$/;
const WORKING = /\([^()]*esc to int/;
const WITHOUT_COUNT = /esc to interrupt\)(?: · Running\b.*)?$/;

/** How many commands Codex says that it runs in the background, in a line of its own or at the end
 * of the working line. Null when the box of Codex is not open, as behind a dialog, or when a narrow
 * pane cuts the line. */
export function codexTerminals(rawScreen: string): number | null {
  const above = linesAboveInput(rawScreen, "codex");
  if (!above) return null;
  // It is below all text of the agent, and only a waiting message is below it.
  const line = above.findLast((text) => [COUNT, CUT_COUNT, WORKING].some((is) => is.test(text)));
  if (line === undefined || WITHOUT_COUNT.test(line)) return 0;
  const count = COUNT.exec(line)?.[1];
  return count === undefined ? null : Number(count);
}
