/** The dialog in which Claude shows a plan. A pane that is too low shows the end of the plan only,
 * and the text is drawn from Markdown. -> See: `doc/main/cli/prompts.md#plans` */

import type { PromptPermission } from "../prompts.ts";
import { CLAUDE_FRAME, CLAUDE_HIDDEN_PART, CLAUDE_ROW, CLAUDE_RULE, displayWidth, isBlank, items, trimBlank, wrapped, type Wrapped } from "./screen-text.ts";

/** The row that lets the edits run. `label` is for a phone. */
export interface OtherApproval {
  row: string;
  label: string;
}

export interface PlanDialog {
  /** The rows of the plan that the pane shows. */
  rows: string[];
  isWhole: boolean;
  /** The end of the path, as the footer has it. */
  file: string;
  /** The row that approves the plan and each edit apart. */
  approveKey: `${number}`;
  /** Only when it is the one row above, with words that were recorded. Its key is 1. */
  other: OtherApproval | null;
  cursor: number;
  textRow: number;
  text: Wrapped | null;
}

export const PLAN_TEXT_ROW = "Tell Claude what to change";
const APPROVE_ROW = "Yes, manually approve edits";
const OTHER_ROWS: OtherApproval[] = [
  { row: "Yes, and use auto mode", label: "Use auto mode" },
  { row: "Yes, auto-accept edits", label: "Auto-accept edits" },
  { row: "Yes, and switch to BYPASS PERMISSIONS (no further prompts) for this session", label: "Bypass permissions" },
];
const TEXT_ROW_HINT = "shift+tab to approve with this feedback";
const TITLE = "Ready to code? Here is Claude's plan:";
const FOOTER = /^ctrl\+g to edit in [^·]+ · […~]?(\S+\.md) · esc to cancel$/;

const joined = (lines: string[]) => lines.map((line) => line.trim()).filter(Boolean).join(" ");

export function readPlan(lines: string[]): PlanDialog | null {
  const end = CLAUDE_RULE.test(lines.at(-1) ?? "") ? lines.length - 1 : lines.length;
  const top = lines.slice(0, end).findLastIndex((line) => CLAUDE_RULE.test(line));
  if (top < 2 || !isBlank(lines[top - 1]!) || !CLAUDE_FRAME.test(lines[top - 2]!)) return null;
  const [question, ...below] = trimBlank(lines.slice(top + 1, end));
  const rowsEnd = below.findIndex((line, i) => i > 0 && (isBlank(line) || CLAUDE_HIDDEN_PART.test(line)));
  if (question !== " Would you like to proceed?" || rowsEnd === -1) return null;

  const choice = readChoice(trimBlank(below.slice(0, rowsEnd)), displayWidth(lines[top]!));
  const footer = below.slice(rowsEnd).filter((line) => !isBlank(line) && !CLAUDE_HIDDEN_PART.test(line));
  const file = FOOTER.exec(joined(footer))?.[1];
  const above = lines.slice(0, top - 2);
  const frame = above.findLastIndex((line) => CLAUDE_FRAME.test(line));
  const start = above.findLastIndex((line) => CLAUDE_RULE.test(line));
  const isWhole = frame !== -1;
  if (!choice || !file || (isWhole && joined(above.slice(start + 1, frame)) !== TITLE)) return null;
  return { ...choice, file, isWhole, rows: above.slice(frame + 1) };
}

function readChoice(lines: string[], width: number): Pick<PlanDialog, "approveKey" | "other" | "cursor" | "textRow" | "text"> | null {
  const rows = items(lines, CLAUDE_ROW)?.map(([first, ...others]) => {
    const [, mark, number, text] = CLAUDE_ROW.exec(first!)!;
    return { isCurrent: mark !== " ", number: Number(number), text: text!, others };
  });
  if (!rows || rows.length < 2 || !rows.every(({ number }, i) => number === i + 1)) return null;
  if (rows.filter(({ isCurrent }) => isCurrent).length !== 1) return null;

  const last = rows.at(-1)!;
  const names = rows.slice(0, -1).map(({ text, others }) => joined([text, ...others]));
  const known = names.slice(0, -1).map((name) => OTHER_ROWS.find(({ row }) => row === name));
  if (names.at(-1) !== APPROVE_ROW || !known.every((other, i) => other || names[i]!.startsWith("Yes, and "))) return null;
  const hint = last.others.findIndex((_, i) => joined(last.others.slice(i)) === TEXT_ROW_HINT);
  if (hint === -1) return null;
  const text = wrapped(last.text, last.others.slice(0, hint), 6, width);
  if (!text) return null;
  return {
    approveKey: `${names.length}`,
    other: (known.length === 1 && known[0]) || null,
    cursor: rows.findIndex(({ isCurrent }) => isCurrent),
    textRow: names.length,
    text: joined(text.rows) === PLAN_TEXT_ROW ? null : text,
  };
}

/** Nobody wrote in it, and a digit is not text there. */
export const isPlanUntouched = ({ text, cursor, textRow }: PlanDialog): boolean => text === null && cursor !== textRow;

const LIST_MARK = /^\s*(?:\d+|[a-z]+)[.)]\s/;
const TABLE_ROW = /^\s*\|/;
const DRAWN = /[│┌├└]/;

/** Letters and digits: all else can be a mark of Markdown or of the drawing. */
const plain = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, "");

const cellsOf = (line: string) => line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/);

/** On a narrow pane Claude draws each cell of a table as a line, below the name of its column. */
function listTables(lines: string[]): string[] {
  let names: string[] | null = null;
  return lines.flatMap((line) => {
    const cells = TABLE_ROW.test(line) ? cellsOf(line) : null;
    if (cells && names) return cells.map((cell, i) => `${names![i] ?? ""} ${cell}`);
    names = cells;
    return cells ? [] : [line];
  });
}

const plainPlan = (lines: string[]) => plain(lines
  .filter((line) => !/^\s*(```|~~~)/.test(line) && !DRAWN.test(line))
  .map((line) => line.replace(/^[\s>]*\d+[.)]\s/, "").replace(/\[([^\]]*)\]\([^)\s]*\)/g, "$1"))
  .join("\n"));

/** The shown rows are the end of this plan. The cells of a table with a frame wrap side by side,
 * so it is not compared. Claude counts a list again, with letters in a nested one. */
export function showsPlan({ rows, isWhole, file }: PlanDialog, { plan, path }: PromptPermission & { kind: "plan" }): boolean {
  const lines = plan.split("\n").filter((line) => !/^[\s|:-]*\|[\s|:-]*$/.test(line));
  const forms = [lines.filter((line) => !TABLE_ROW.test(line)), listTables(lines)].map(plainPlan);
  return path !== undefined && path.endsWith(file) && forms.some((text) => endsWithRows(text, rows, isWhole));
}

function endsWithRows(text: string, rows: string[], isWhole: boolean): boolean {
  let rest = text;
  let hasText = false;
  for (const row of rows.toReversed()) {
    if (DRAWN.test(row)) continue;
    const shown = [row, row.replace(LIST_MARK, "")].map(plain).find((part) => rest.endsWith(part));
    if (shown === undefined) return false;
    rest = rest.slice(0, rest.length - shown.length);
    hasText ||= shown !== "";
  }
  return hasText && (!isWhole || rest === "");
}
