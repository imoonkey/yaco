/** The dialog in which Claude shows a plan. The pane can show a part of the plan only, and the text
 * is drawn from Markdown. -> See: `doc/main/cli/prompts.md#plans` */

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
  /** The rows start where the plan starts, and end where it ends. */
  hasStart: boolean;
  hasEnd: boolean;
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

const FULLSCREEN_TOP = /^▔+$/;

interface PlanLayout {
  lines: string[];
  isCutAbove: boolean;
  isCutBelow: boolean;
}

/** The fullscreen renderer draws the same dialog two columns further right, below a line of its
 * own. The plan scrolls there, and an arrow in the last column says that a part is hidden. */
function planLayout(screen: string[]): PlanLayout {
  const top = screen.findLastIndex((line) => FULLSCREEN_TOP.test(line));
  const inner = screen.slice(top + 1);
  if (top === -1 || !inner.every((line) => /^( {2}|$)/.test(line))) return { lines: screen, isCutAbove: true, isCutBelow: false };
  const lines = inner.map((line) => line.slice(2));
  const last = lines.findLastIndex((line) => CLAUDE_RULE.test(line)) - 1;
  const isCutAbove = / ↑$/.test(lines[0] ?? "");
  const isCutBelow = / ↓$/.test(lines[last] ?? "");
  const hasArrow = (i: number) => (i === 0 && isCutAbove) || (i === last && isCutBelow);
  return { lines: lines.map((line, i) => (hasArrow(i) ? line.slice(0, -1).trimEnd() : line)), isCutAbove, isCutBelow };
}

export function readPlan(screen: string[]): PlanDialog | null {
  const { lines, isCutAbove, isCutBelow } = planLayout(CLAUDE_RULE.test(screen.at(-1) ?? "") ? screen.slice(0, -1) : screen);
  const top = lines.findLastIndex((line) => CLAUDE_RULE.test(line));
  if (top === -1) return null;
  const [question, ...below] = trimBlank(lines.slice(top + 1));
  const rowsEnd = below.findIndex((line, i) => i > 0 && (isBlank(line) || CLAUDE_HIDDEN_PART.test(line)));
  if (question !== " Would you like to proceed?" || rowsEnd === -1) return null;

  const choice = readChoice(trimBlank(below.slice(0, rowsEnd)), displayWidth(lines[top]!));
  const footer = below.slice(rowsEnd).filter((line) => !isBlank(line) && !CLAUDE_HIDDEN_PART.test(line));
  const file = FOOTER.exec(joined(footer))?.[1];
  const above = trimBlank(lines.slice(0, top));
  const hasEnd = CLAUDE_FRAME.test(above.at(-1) ?? "");
  const shown = hasEnd ? above.slice(0, -1) : above;
  const frame = shown.findLastIndex((line) => CLAUDE_FRAME.test(line));
  const start = shown.findLastIndex((line) => CLAUDE_RULE.test(line));
  const hasStart = frame !== -1;
  if (!choice || !file || (!hasStart && !isCutAbove) || (!hasEnd && !isCutBelow)) return null;
  const title = joined(shown.slice(start + 1, Math.max(frame, 0)));
  if (hasStart && title !== TITLE && !(isCutAbove && start === -1 && TITLE.endsWith(title))) return null;
  return { ...choice, file, hasStart, hasEnd, rows: shown.slice(frame + 1) };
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

/** The shown rows are a part of this plan, in one piece. The cells of a table with a frame wrap side by side,
 * so it is not compared. Claude counts a list again, with letters in a nested one. */
export function showsPlan(dialog: PlanDialog, { plan, path }: PromptPermission & { kind: "plan" }): boolean {
  const lines = plan.split("\n").filter((line) => !/^[\s|:-]*\|[\s|:-]*$/.test(line));
  const forms = [lines.filter((line) => !TABLE_ROW.test(line)), listTables(lines)].map(plainPlan);
  return path !== undefined && path.endsWith(dialog.file) && forms.some((text) => hasRows(text, dialog));
}

function hasRows(text: string, { rows, hasStart, hasEnd }: PlanDialog): boolean {
  const shown = rows.filter((row) => !DRAWN.test(row)).map((row) => [row, row.replace(LIST_MARK, "")].map(plain)).toReversed();
  if (hasEnd) return endsWithRows(text, shown, hasStart);
  return Array.from(text, (_, i) => i + 1).some((end) => endsWithRows(text.slice(0, end), shown, hasStart));
}

function endsWithRows(text: string, rows: string[][], isWhole: boolean): boolean {
  let rest = text;
  let hasText = false;
  for (const forms of rows) {
    const shown = forms.find((part) => rest.endsWith(part));
    if (shown === undefined) return false;
    rest = rest.slice(0, rest.length - shown.length);
    hasText ||= shown !== "";
  }
  return hasText && (!isWhole || rest === "");
}
