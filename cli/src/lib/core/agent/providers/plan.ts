/** The dialog in which Claude shows a plan. A low pane shows the start or the end of it only, and
 * the text is drawn from Markdown. -> See: `doc/main/cli/prompts.md#plans` */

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
  /** The path as the footer has it: its end, and a part before the "…" in it. */
  file: { start: string; end: string };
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
const FOOTER = /^ctrl\+g to edit in [^·]+ · (?:~(\S*)…|[…~])?(\S+\.md) · esc to cancel$/;

const joined = (lines: string[]) => lines.map((line) => line.trim()).filter(Boolean).join(" ");

/** Below 28 rows the fullscreen renderer has the first line only. */
const LOW_TITLE = "Ready to code?";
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
  const [, pathStart = "", pathEnd] = FOOTER.exec(joined(footer)) ?? [];
  const above = lines.slice(0, top);
  const last = above.findLastIndex((line) => !isBlank(line));
  const hasFrame = CLAUDE_FRAME.test(above[last] ?? "");
  // Without an arrow, the fullscreen renderer can hide that frame, but no text.
  const hasEnd = hasFrame || (fullscreen !== null && !fullscreen.isCutBelow);
  if (!choice || !pathEnd || (!fullscreen && (!hasFrame || last !== top - 2))) return null;
  const shown = hasFrame ? above.slice(0, last) : above;
  const frame = shown.findLastIndex((line) => CLAUDE_FRAME.test(line));
  const start = shown.findLastIndex((line) => CLAUDE_RULE.test(line));
  const hasStart = frame !== -1;
  const title = joined(shown.slice(start + 1, Math.max(frame, 0)));
  const isTitle = title === TITLE || (fullscreen !== null && title === LOW_TITLE);
  if (hasStart ? !isTitle : !hasEnd || (fullscreen && !fullscreen.isCutAbove)) return null;
  return { ...choice, file: { start: pathStart, end: pathEnd }, hasStart, hasEnd, width, rows: shown.slice(frame + 1) };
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
const TABLE_RULE = /^\s*\|\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const DRAWN = /[│┌├└]/;
const FRAMED_ROW = /^\s*[│┌├└].*[│┐┤┘]$/;

/** Letters and digits: all else can be a mark of Markdown or of the drawing. */
const plain = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, "");

const cellsOf = (line: string) => line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/);

const NUMBER = /^[\s>]*\d+[.)]\s/;
const NUMBER_ROW = /^\s*(?:\d+|[a-z]|[ivx]+)[.)]\s/;
const HOME = /^\/(?:root|(?:home|Users)\/[^/]+)$/;

interface PlanLine {
  text: string;
  isNumbered: boolean;
  isTable?: true;
}

/** On a narrow pane Claude draws each cell of a table as a line, below the name of its column. On
 * a wide one it draws a frame, and the table is one line here, without its text. */
function planLines(plan: string, isNarrow: boolean): PlanLine[] {
  let code: string | null = null;
  let names: string[] | null = null;
  let ruleAt = -1;
  const lines = plan.split("\n");
  return lines.flatMap((line, i): PlanLine[] => {
    const fence = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (code === null ? fence : fence?.startsWith(code) && line.trim() === fence) {
      code = code === null ? fence! : null;
      return [];
    }
    if (code !== null) return [{ text: line, isNumbered: false }];
    const [rule = "", firstRow = ""] = lines.slice(i + 1, i + 3);
    if (names === null && TABLE_ROW.test(line) && TABLE_RULE.test(rule)) {
      [names, ruleAt] = [cellsOf(line), i + 1];
      if (!isNarrow) return [{ text: "", isNumbered: false, isTable: true }];
      return TABLE_ROW.test(firstRow) ? [] : [{ text: line, isNumbered: false }];
    }
    if (names !== null && TABLE_ROW.test(line)) {
      if (!isNarrow || i === ruleAt) return [];
      const cells = cellsOf(line);
      return Array.from({ length: Math.max(names.length, cells.length) }, (_, column) =>
        ({ text: textOf(`${names![column] ?? ""} ${cells[column] ?? ""}`), isNumbered: false }));
    }
    names = null;
    return [{ text: textOf(line), isNumbered: NUMBER.test(line) }];
  });
}

const textOf = (line: string) => line.replace(NUMBER, "").replace(/\[([^\]]*)\]\([^)\s]*\)/g, "$1");

/** The shown rows are the start or the end of this plan. The cells of a table with a frame wrap
 * side by side, so it is not compared. Claude counts a list again, with letters in a nested one. */
export function showsPlan({ rows, hasStart, hasEnd, file, width }: PlanDialog, { plan, path }: PromptPermission & { kind: "plan" }): boolean {
  if (!path?.endsWith(file.end) || (file.start !== "" && !HOME.test(path.slice(0, path.indexOf(file.start))))) return false;
  return [false, true].map((isNarrow) => planLines(plan, isNarrow))
    .some((lines) => (hasEnd ? endsWithRows(lines, rows, hasStart) : startsWithRows(lines, rows, width)));
}

function endsWithRows(lines: PlanLine[], rows: string[], isWhole: boolean): boolean {
  let rest = plain(lines.map(({ text }) => text).filter((text) => !DRAWN.test(text)).join("\n"));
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

/** Each line of the plan starts in a row of its own. */
function startsWithRows(lines: PlanLine[], rows: string[], width: number): boolean {
  const waiting = lines.filter(({ text, isTable }) => isTable || plain(text) !== "").toReversed();
  let line: string[] = [];
  let place = 0;
  let lastText = -1;
  let isInTable = false;
  for (const [i, row] of rows.entries()) {
    if (place === line.length && waiting.at(-1)?.isTable && FRAMED_ROW.test(row)) {
      isInTable = true;
      continue;
    }
    if (plain(row) === "") continue;
    let shown = row;
    if (place === line.length) {
      if (isInTable) waiting.pop();
      isInTable = false;
      const next = waiting.pop();
      if (!next) return false;
      [line, place] = [Array.from(next.text.replace(/[^\p{L}\p{N}]+$/u, "")), 0];
      if (next.isNumbered) shown = row.replace(NUMBER_ROW, "");
    }
    for (const letter of plain(shown)) {
      while (place < line.length && plain(line[place]!) === "") place++;
      if (line[place++] !== letter) return false;
    }
    lastText = i;
  }
  return lastText !== -1 && (place === line.length || (lastText === rows.length - 1 && isFull(rows[lastText]!, line.slice(place).join(""), width)));
}

/** A row can stop inside a line only where the next word, or the next letter of a word, has no
 * room in it. */
function isFull(row: string, rest: string, width: number): boolean {
  const [, gap, word] = /^[^\p{L}\p{N}\s]*(\s*)(\S+)/u.exec(rest)!;
  const drawn = word!.replace(/[*_~`]/g, "");
  const [letter = ""] = drawn;
  const next = gap === "" || displayWidth(letter) === 2 ? letter : drawn;
  return displayWidth(row) + gap!.length + displayWidth(next) > width - WRAP_SLACK;
}
