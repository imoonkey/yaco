/** The menus of `/model`. Each row must have its known form, or it is another dialog.
 * -> See: `doc/main/cli/providers.md#model-and-effort` */

import { stripAnsi } from "../model.ts";
import { inputBoxOpen } from "./input-box.ts";

export interface ModelChoice {
  name: string;
  detail: string;
}

export interface MenuRow extends ModelChoice {
  number: number;
}

interface MenuList {
  rows: MenuRow[];
  /** The index of the row that has the cursor. */
  at: number;
  /** Rows are scrolled away below. */
  more: boolean;
}

export type ModelMenu =
  | { kind: "box" }
  | ({ kind: "models"; effort: string | null } & MenuList)
  | ({ kind: "efforts"; model: string; /** The cursor is on what the session has. */ isCurrent: boolean } & MenuList)
  | { kind: "switch"; model: string };

const EFFORTS = new Map([
  ["claude", ["low", "medium", "high", "xhigh", "max"]],
  ["codex", ["low", "medium", "high", "xhigh"]],
]);
export const effortsOf = (provider: string): readonly string[] => EFFORTS.get(provider) ?? [];

/** The word of the logs for the word of the menu. */
export const effortId = (label: string): string => (label === "Extra high" ? "xhigh" : label.toLowerCase());

const MARKS = / (?:✔|\((?:current|default)\))$/;

function readList(lines: string[], isRow: RegExp): MenuList | null {
  const rows: MenuRow[] = [];
  let at = -1;
  let more = false;
  let column = 0;
  for (const line of lines) {
    const [, start, cursor, number, text] = isRow.exec(line) ?? [];
    if (text !== undefined) {
      if (cursor !== " " && at !== -1) return null;
      if (cursor !== " ") at = rows.length;
      const [name = "", gap = ""] = text.split(/( {2,})/);
      column = start!.length + name.length + gap.length;
      rows.push({ number: Number(number), name, detail: line.slice(column) });
    } else if (line === "↓") more = true;
    else if (/^ {6,}\S/.test(line) && rows.length > 0) { // Both columns can wrap.
      const { number: of, name, detail } = rows.pop()!;
      rows.push({ number: of, name: joined([name, line.slice(0, column)]), detail: joined([detail, line.slice(column)]) });
    } else if (line !== "↑") return null;
  }
  const isWhole = rows.every(({ name, number }, i) => name !== "" && number === rows[0]!.number + i);
  return at !== -1 && isWhole ? { rows: rows.map((row) => ({ ...row, name: row.name.replace(MARKS, "") })), at, more } : null;
}

/** Claude has two forms of its menu: "Haiku 5.5  Fastest…" and "Haiku  Haiku 5.5 · Fastest…". */
function withVersion(row: MenuRow): MenuRow {
  const [, model, detail = ""] = /^(\S+ [\d.]+)(?: · (.*))?$/.exec(row.detail) ?? [];
  return model?.startsWith(`${row.name} `) ? { ...row, name: model, detail } : row;
}

const joined = (lines: string[]): string => lines.map((line) => line.trim()).filter(Boolean).join(" ");

const CLAUDE_TOP = /^▔+$/;
const CLAUDE_ROW = /^( {2}([❯ ]) (\d+)\. +)(\S.*)$/;
/** A narrow pane has the words about the chosen row below the list, as one paragraph. */
const CLAUDE_CHOSEN = /^ {2}\w/;
const CLAUDE_MORE = /^ {4}▸ +More models$/;
const CLAUDE_INTRO = "Your pick is the default for new sessions. For other models, use --model.";
const CLAUDE_EFFORT = /^ {2}\S (\w+) effort(?: \(default\))? ←\/→ to adjust$/;
/** The highest effort has a warning above the footer. */
const CLAUDE_FOOTER = /^(?:May use excessive tokens resulting in long response times or overthinking\. Use sparingly for the hardest tasks\. )?(?:↑\/↓ to navigate · )?s to use this session only · enter to save · esc to cancel$/;
const CLAUDE_SWITCH = /^Your next response will be slower and use more tokens This conversation is cached for the current model\. Switching to (.+) means the full history gets re-read\. ❯ 1\. Yes, switch to (.+) 2\. No, go back enter to confirm · esc to cancel$/;

function claudeMenu(lines: string[]): ModelMenu | null {
  const top = lines.findLastIndex((line) => CLAUDE_TOP.test(line));
  const title = lines[top + 1];
  const body = lines.slice(top + 2);
  if (top === -1) return null;
  if (title === "  Switch model?") {
    const [, model, answer] = CLAUDE_SWITCH.exec(joined(body)) ?? [];
    return model !== undefined && model === answer ? { kind: "switch", model } : null;
  }
  const first = body.findIndex((line) => CLAUDE_ROW.test(line));
  const end = body.findIndex((line) => CLAUDE_MORE.test(line) || CLAUDE_EFFORT.test(line) || CLAUDE_FOOTER.test(joined([line])));
  if (title !== "  Select model" || first === -1 || end < first || joined(body.slice(0, first)) !== CLAUDE_INTRO) return null;
  const rest = body.slice(end).filter((line) => line !== "" && !CLAUDE_MORE.test(line));
  const effort = CLAUDE_EFFORT.exec(rest[0] ?? "")?.[1];
  if (!CLAUDE_FOOTER.test(joined(effort ? rest.slice(1) : rest))) return null;
  const listed = body.slice(first, end);
  const afterRows = listed.findLastIndex((line) => line !== "" && !CLAUDE_CHOSEN.test(line)) + 1;
  if (listed.slice(afterRows).join("\n").trim().includes("\n\n")) return null;
  const list = readList(listed.slice(0, afterRows).filter((line) => line !== ""), CLAUDE_ROW);
  return list && { kind: "models", ...list, rows: list.rows.map(withVersion), effort: effort ? effortId(effort) : null };
}

const CODEX_ROW = /^(([› ]) {1,2}(\d+)\. )(\S.*)$/;
const CODEX_MODELS = "  Select Model and Effort";
const CODEX_EFFORTS = /^ {2}Select Reasoning Level for (\S.*)$/;

function codexMenu(lines: string[]): ModelMenu | null {
  const title = lines.findLastIndex((line) => line === CODEX_MODELS || CODEX_EFFORTS.test(line));
  if (title === -1) return null;
  const list = readList(lines.slice(title + 1, -1).filter((line) => line !== ""), CODEX_ROW);
  const model = CODEX_EFFORTS.exec(lines[title]!)?.[1];
  const isCurrent = lines.at(-1) === "  enter session · esc back";
  if (!list) return null;
  if (model === undefined) return lines.at(-1) === "  enter select · esc back" ? { kind: "models", ...list, effort: null } : null;
  return isCurrent || lines.at(-1) === "  enter default · s session · esc back" ? { kind: "efforts", model, isCurrent, ...list } : null;
}

const READERS = new Map([["claude", claudeMenu], ["codex", codexMenu]]);

export function readModelMenu(rawScreen: string, provider: string): ModelMenu | null {
  if (inputBoxOpen(rawScreen, provider)) return { kind: "box" };
  return READERS.get(provider)?.(stripAnsi(rawScreen).trimEnd().split("\n").map((line) => line.trimEnd())) ?? null;
}
