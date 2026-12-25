import { stripAnsi } from "../model.ts";

const RULE = /^[─▔]{3,}$/;
const MENU = /^What do you want to do\? (❯ )?1\. Stop and wait for limit to reset .*enter to confirm · esc to cancel$/;

/** The menu that Claude opens at its usage limit. One of its rows buys credits, so the only safe
 * key is Escape. All of it must fit, or it is another dialog. */
export function limitMenuOpen(rawScreen: string): boolean {
  const lines = stripAnsi(rawScreen).trimEnd().split("\n").map((line) => line.trim());
  if (RULE.test(lines.at(-1)!)) lines.pop();
  const top = lines.findLastIndex((line) => RULE.test(line));
  return top !== -1 && MENU.test(lines.slice(top + 1).filter(Boolean).join(" "));
}
