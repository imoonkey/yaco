/** The dialog in which Claude shows a plan. The pane can show a part of the plan only, and the text
 * is drawn from Markdown. -> See: `doc/main/cli/prompts.md#plans` */

import type { PromptPermission } from "../prompts.ts";
import { CLAUDE_FRAME, CLAUDE_HIDDEN_PART, CLAUDE_ROW, CLAUDE_RULE, displayWidth, isBlank, items, trimBlank, WRAP_SLACK, wrapped, type Wrapped } from "./screen-text.ts";

/** The row that lets the edits run. `label` is for a phone. */
export interface OtherApproval {
  row: string;
  label: string;
}

export interface PlanDialog {
  /** The rows of the plan that the pane shows, and the width in which they wrap. */
  rows: string[];
  width: number;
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
const FOOTER = /^ctrl\+g to edit in [^·]+ · (?:\S*…|~)?(\S+\.md) · esc to cancel$/;

const joined = (lines: string[]) => lines.map((line) => line.trim()).filter(Boolean).join(" ");

/** Below 28 rows the fullscreen renderer has the first line only. */
const LOW_TITLE = "Ready to code?";
const TITLE_ENDS = ["", "Here is Claude's plan:"];
const FULLSCREEN_TOP = /^▔+$/;

interface FullscreenLayout {
  lines: string[];
  isCutAbove: boolean;
  isCutBelow: boolean;
}

/** The fullscreen renderer draws the same dialog two columns further right, below a line of its
 * own. The plan scrolls there, and an arrow in the last column says that a part is hidden. */
function readFullscreen(screen: string[]): FullscreenLayout | null {
  const top = screen.findLastIndex((line) => FULLSCREEN_TOP.test(line));
  const inner = screen.slice(top + 1);
  if (top === -1 || !inner.every((line) => /^( {2}|$)/.test(line))) return null;
  const last = inner.findLastIndex((line) => CLAUDE_RULE.test(line.slice(2))) - 1;
  const hasArrow = (line: string | undefined, arrow: string) =>
    line !== undefined && line.endsWith(` ${arrow}`) && displayWidth(line) === screen[top]!.length;
  const [isCutAbove, isCutBelow] = [hasArrow(inner[0], "↑"), hasArrow(inner[last], "↓")];
  const lines = inner.map((line, i) =>
    ((i === 0 && isCutAbove) || (i === last && isCutBelow) ? line.slice(2, -1).trimEnd() : line.slice(2)));
  return { lines, isCutAbove, isCutBelow };
}

export function readPlan(rawScreen: string[]): PlanDialog | null {
  const screen = CLAUDE_RULE.test(rawScreen.at(-1) ?? "") ? rawScreen.slice(0, -1) : rawScreen;
  const fullscreen = readFullscreen(screen);
  const lines = fullscreen?.lines ?? screen;
  const top = lines.findLastIndex((line) => CLAUDE_RULE.test(line));
  if (top === -1) return null;
  const [question, ...below] = trimBlank(lines.slice(top + 1));
  const rowsEnd = below.findIndex((line, i) => i > 0 && (isBlank(line) || CLAUDE_HIDDEN_PART.test(line)));
  if (question !== " Would you like to proceed?" || rowsEnd === -1) return null;

  const width = displayWidth(lines[top]!);
  const choice = readChoice(trimBlank(below.slice(0, rowsEnd)), width);
  const footer = below.slice(rowsEnd).filter((line) => !isBlank(line) && !CLAUDE_HIDDEN_PART.test(line));
  const file = FOOTER.exec(joined(footer))?.[1];
  const above = lines.slice(0, top);
  const last = above.findLastIndex((line) => !isBlank(line));
  const hasEnd = CLAUDE_FRAME.test(above[last] ?? "");
  if (!choice || !file || (fullscreen ? !hasEnd && !fullscreen.isCutBelow : !hasEnd || last !== top - 2)) return null;
  const shown = hasEnd ? above.slice(0, last) : above;
  const frame = shown.findLastIndex((line) => CLAUDE_FRAME.test(line));
  const start = shown.findLastIndex((line) => CLAUDE_RULE.test(line));
  const hasStart = frame !== -1;
  const title = joined(shown.slice(start + 1, Math.max(frame, 0)));
  const isTitle = title === TITLE || (fullscreen && title === LOW_TITLE) || (fullscreen?.isCutAbove && start === -1 && TITLE_ENDS.includes(title));
  if (hasStart ? !isTitle : fullscreen && !fullscreen.isCutAbove) return null;
  return { ...choice, file, hasStart, hasEnd, width, rows: shown.slice(frame + 1) };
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

/** The lines of a plan without the marks that the TUI does not draw. */
const drawnLines = (lines: string[]) => lines
  .filter((line) => !/^\s*(```|~~~)/.test(line) && !DRAWN.test(line))
  .map((line) => line.replace(/^[\s>]*(\d+[.)]|[-*+])\s+/, "").replace(/\[([^\]]*)\]\([^)\s]*\)/g, "$1").replace(/\*\*|`/g, ""))
  .filter((line) => plain(line) !== "");

/** The shown rows are a part of this plan, in one piece. The cells of a table with a frame wrap
 * side by side, so it is not compared. Claude counts a list again, with letters in a nested one. */
export function showsPlan(dialog: PlanDialog, { plan, path }: PromptPermission & { kind: "plan" }): boolean {
  if (!path?.endsWith(dialog.file)) return false;
  const lines = plan.split("\n").filter((line) => !/^[\s|:-]*\|[\s|:-]*$/.test(line));
  const hasTable = lines.some((line) => TABLE_ROW.test(line));
  return hasRows(drawnLines(lines.filter((line) => !TABLE_ROW.test(line))), dialog)
    || (hasTable && hasRows(drawnLines(listTables(lines)), dialog));
}

function hasRows(lines: string[], { rows, hasStart, hasEnd, width }: PlanDialog): boolean {
  const isText = (row: string) => !DRAWN.test(row) && plain(row) !== "";
  const texts = rows.filter(isText);
  if (texts.length === 0) return false;
  const pattern = texts.map((row) => {
    const mark = plain(LIST_MARK.exec(row)?.[0] ?? "");
    return `${mark && `(?:${mark})?`}${plain(row).slice(mark.length)}`;
  }).join("");
  const text = lines.map(plain).join("");
  const found = new RegExp(`${hasStart ? "^" : ""}${pattern}${hasEnd ? "$" : ""}`, "gu");
  const [first, last] = [isText(rows[0]!) ? rows[0]! : null, isText(rows.at(-1)!) ? rows.at(-1)! : null];
  for (let match = found.exec(text); match; match = found.exec(text)) {
    const [start, end] = [match.index, match.index + match[0].length];
    const startsRight = first !== null && text.startsWith(plain(first), start) ? wrapsBefore(lines, start, first, width) : cutLine(lines, start) === null;
    if (startsRight && (last ? wrapsAfter(lines, end, last, width) : cutLine(lines, end) === null)) return true;
    found.lastIndex = start + 1;
  }
  return false;
}

/** The line that has this place of the text inside it. Null: a line starts or ends there. */
function cutLine(lines: string[], place: number): { left: string; right: string } | null {
  let rest = place;
  for (const line of lines) {
    if (rest === 0) return null;
    const { length } = plain(line);
    if (rest < length) {
      let left = "";
      for (const char of line) {
        if (rest === 0) break;
        left += char;
        rest -= plain(char).length;
      }
      return { left, right: line.slice(left.length) };
    }
    rest -= length;
  }
  return null;
}

/** The first row of the pane can go on with a line only when the hidden part has filled a row. */
function wrapsBefore(lines: string[], place: number, row: string, width: number): boolean {
  const cut = cutLine(lines, place);
  const [, indent, word] = /^(\s*)(\S*)/.exec(row)!;
  return cut === null || indent!.length + displayWidth(cut.left) + displayWidth(word!) > width - WRAP_SLACK;
}

/** The last row can stop inside a line only when the next word has no room in it. */
function wrapsAfter(lines: string[], place: number, row: string, width: number): boolean {
  const cut = cutLine(lines, place);
  if (cut === null) return true;
  const [, gap, word] = /^[^\p{L}\p{N}\s]*(\s*)(\S*)/u.exec(cut.right)!;
  const [char = ""] = word!;
  return displayWidth(row) + gap!.length + displayWidth(displayWidth(char) === 2 ? char : word!) > width - WRAP_SLACK;
}
