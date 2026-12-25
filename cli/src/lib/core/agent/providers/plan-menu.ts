/** "Implement this plan?", which Codex opens after the turn that wrote a plan. The menu does not
 * show the plan. All of it must fit, or it is another dialog.
 * -> See: `doc/main/cli/prompts.md#the-plan-of-codex` */

const TITLE = "  Implement this plan?";
const MENU = new RegExp("^" + [
  "(› )?1\\. Yes, implement this plan( Switch to Default and start coding)?",
  "(› )?2\\. Yes, clear context and implement( Fresh thread with this plan| Start a fresh thread \\(current context: [^()]+\\))?",
  "(› )?3\\. No, stay in Plan mode( Continue planning with the model)?",
  "enter select · esc back",
].join(" ") + "$");

export function planMenuOpen(lines: string[]): boolean {
  const rows = lines.slice(lines.lastIndexOf(TITLE) + 1);
  const text = rows.join(" ").replace(/\s+/g, " ").trim();
  return rows.length < lines.length && MENU.test(text) && text.split("› ").length === 2;
}
