/** "Implement this plan?", which Codex opens after the turn that wrote a plan. The menu does not
 * show the plan. All of it must fit, or it is another dialog.
 * -> See: `doc/main/cli/prompts.md#the-plan-of-codex` */

const TITLE = "  Implement this plan?";
const MENU = new RegExp("^" + [
  "(› )?1\\. Yes, implement this plan( Switch to Default and start coding)?",
  "(› )?2\\. Yes, clear context and implement( Fresh thread with this plan| Start a fresh thread \\(current context: \\d+(\\.\\d+)?[%KM]? used\\))?",
  "(› )?3\\. No, stay in Plan mode( Continue planning with the model)?",
].join(" ") + "$");
const ROW = /^([› ]) \d\. /;
const FOOTER = "  enter select · esc back";

export function planMenuOpen(lines: string[]): boolean {
  const title = lines.lastIndexOf(TITLE);
  if (title === -1 || lines.at(-1) !== FOOTER) return false;
  const rows = lines.slice(title + 1, -1);
  const starts = rows.flatMap((line) => ROW.exec(line)?.[1] ?? []);
  return starts.length === 3 && starts.filter((mark) => mark === "›").length === 1
    && MENU.test(rows.join(" ").replace(/\s+/g, " ").trim());
}
