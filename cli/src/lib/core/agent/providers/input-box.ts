/** The text of the user and that of an empty box differ only in style. A dialog takes the place
 * of the box. -> See: `doc/main/cli/providers.md#input-box` */

import { stripAnsi } from "../model.ts";
import { displayWidth, showsText, WRAP_SLACK } from "./screen-text.ts";

export interface InputBox {
  text: string;
  placeholder: boolean;
}

interface Style {
  dim: boolean;
  gray: boolean;
}

/** `cut`: the first rows are scrolled away in the box. `clipped`: they are above the pane, with the
 * upper rule. */
interface Draft {
  rows: string[];
  cut: boolean;
  clipped: boolean;
}

interface BoxRules {
  find(lines: string[], rawLines: string[]): { start: number; end: number } | null;
  isPlaceholder(style: Style): boolean;
  fixedHints: RegExp | null;
  popup: RegExp | null;
  draft(lines: string[], rawLines: string[]): Draft;
}

const isIndented = (line: string) => /^(\s|$)/.test(line);

/** Claude draws a rule above and below its box, also around a dialog. The rows of a dialog are
 * indented; the prompt is not. */
const CLAUDE_RULE = /^───.*─$/;
const CLAUDE_PROMPT = /^[❯!]/;
/** A tall draft scrolls its prompt away, and the rule above says so. */
const CLAUDE_SCROLLED = /^─── ↑ \d+ more ─/;

/** The box of the agents view (Left at an empty prompt) starts a new agent. Its hint is there
 * while it is empty, and this footer while it holds text. */
const CLAUDE_AGENTS_HINT = /^❯\s+describe a task for a new session/;
const CLAUDE_AGENTS_FOOTER = /(^|· )enter to create( ·|$)/;

/** The last row of the side question (`/btw`) while it has the keys, beside or above the box. */
const CLAUDE_SIDE_HINT = /│ {2,}esc to (?:go back|stop) · ctrl\+x/;
const CLAUDE_SIDE_ROWS = 3;

function findClaudeBox(lines: string[]): { start: number; end: number } | null {
  const end = lines.findLastIndex((line) => CLAUDE_RULE.test(line));
  const top = lines.slice(0, Math.max(end, 0)).findLastIndex((line) => CLAUDE_RULE.test(line));
  if (top === -1 || !lines.slice(end + 1).every(isIndented)) return null;
  const start = top + 1;
  if (lines.slice(Math.max(top - CLAUDE_SIDE_ROWS, 0), top).some((line) => CLAUDE_SIDE_HINT.test(line))) return null;
  if (CLAUDE_AGENTS_HINT.test(lines[start]!) || lines.slice(end + 1).some((line) => CLAUDE_AGENTS_FOOTER.test(line))) return null;
  return CLAUDE_PROMPT.test(lines[start]!) || CLAUDE_SCROLLED.test(lines[top]!) ? { start, end } : null;
}

/** The prompt of the Codex box has a style of its own; the selected row of a dialog and a message
 * in the history share one style with their marker. */
const CODEX_PROMPT = /^(?:\x1b\[[\d;]*m)*[›!]\x1b\[/;
/** Codex draws a rule when it does not know the background of the terminal, else it colours its
 * box. */
const CODEX_RULE = /^─+$/;

function findCodexBox(lines: string[], rawLines: string[]): { start: number; end: number } | null {
  const start = rawLines.findLastIndex((line) => CODEX_PROMPT.test(line));
  const below = lines.slice(start + 1);
  if (start === -1 || !below.every((line) => isIndented(line) || CODEX_RULE.test(line))) return null;
  // A draft that starts with two blank lines reads as empty.
  const end = below.findIndex((line) => line === "" || CODEX_RULE.test(line));
  return { start, end: end === -1 ? lines.length : start + 1 + end };
}

/** The classic renderer does not scroll in the box: a short pane then shows no upper rule. */
function claudeDraft(lines: string[]): Draft {
  const end = lines.findLastIndex((line) => CLAUDE_RULE.test(line));
  const top = lines.slice(0, Math.max(end, 0)).findLastIndex((line) => CLAUDE_RULE.test(line));
  return { rows: lines.slice(top + 1, Math.max(end, 0)), cut: CLAUDE_SCROLLED.test(lines[top] ?? ""), clipped: top === -1 };
}

/** Nothing marks the end of the text: the footer follows, and the text can have blank lines too. */
function codexDraft(lines: string[], rawLines: string[]): Draft {
  const start = rawLines.findLastIndex((line) => CODEX_PROMPT.test(line));
  return start === -1 ? { rows: [], cut: false, clipped: false }
    : { rows: lines.slice(start), cut: lines[start]!.endsWith("↑"), clipped: false };
}

const BOX_RULES = new Map<string, BoxRules>([
  ["claude", {
    find: findClaudeBox,
    isPlaceholder: (style) => style.dim || style.gray,
    fixedHints: /^(Try "|Press up to edit queued )/,
    popup: null,
    draft: claudeDraft,
  }],
  // Its typed text has an explicit colour of the terminal theme, which can be gray.
  ["codex", { find: findCodexBox, isPlaceholder: (style) => style.dim, fixedHints: null, popup: /(^|\s)[@$]\S*$/, draft: codexDraft }],
]);

const ANIMATION = /[\u2800-\u28ff]/g;

const SGR = /\x1b\[([\d;]*)m/g;

function isGrayIndex(index: number): boolean {
  return (index >= 232 && index <= 255) || [8, 59, 102, 145, 188].includes(index);
}

function styleAfter(raw: string): Style {
  const style: Style = { dim: false, gray: false };
  for (const [, params] of raw.matchAll(SGR)) {
    const codes = params!.split(";").map(Number);
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i]!;
      if (code === 0) style.dim = style.gray = false;
      else if (code === 2) style.dim = true;
      else if (code === 22) style.dim = false;
      else if (code === 38 || code === 48) {
        const indexed = codes[i + 1] === 5;
        const [first, second, third] = codes.slice(i + 2);
        if (code === 38) style.gray = indexed ? isGrayIndex(first!) : first === second && second === third;
        i += indexed ? 2 : 4;
      } else if ((code >= 30 && code <= 39) || (code >= 90 && code <= 97)) {
        style.gray = code === 37 || code === 90;
      }
    }
  }
  return style;
}

/** Claude can draw its cursor itself, as a reversed first character of the text: then the style
 * of the text starts after that one. */
const BEFORE_TEXT = /^(?:\x1b\[[\d;]*m|[\s❯›])*(?:(?<=\x1b\[(?:0;)?(?:[1-5];)*7m(?:\x1b\[[\d;]*m)*)[^\x1b](?:\x1b\[[\d;]*m)+)?/u;

function readScreen(rawScreen: string) {
  const rawLines = rawScreen.replace(ANIMATION, " ").trimEnd().split("\n");
  return { rawLines, lines: rawLines.map((line) => stripAnsi(line).trimEnd()) };
}

function findBox(rawScreen: string, providerId: string) {
  const rules = BOX_RULES.get(providerId);
  const { rawLines, lines } = readScreen(rawScreen);
  const box = rules?.find(lines, rawLines);
  return rules && box ? { rules, box, lines, rawLines } : null;
}

/** Give it the visible screen only: in the scrollback an old box can come last. */
export function readInputBox(rawScreen: string, providerId: string): InputBox | null {
  const found = findBox(rawScreen, providerId);
  if (!found) return null;
  const { rules, box, lines, rawLines } = found;

  const text = lines.slice(box.start, box.end)
    .map((line, i) => (i === 0 ? line.replace(/^[❯›]/, "") : line).trim()).join("\n").trim();
  const beforeText = BEFORE_TEXT.exec(rawLines.slice(box.start, box.end).join("\n"))![0];
  // A scrolled draft of Codex with a blank first row starts with its dim arrow.
  return { text, placeholder: text !== "" && !text.startsWith("↑") && rules.isPlaceholder(styleAfter(beforeText)) };
}

/** Null when the box is not open. */
export function linesAboveInput(rawScreen: string, providerId: string): string[] | null {
  const found = findBox(rawScreen, providerId);
  return found && found.lines.slice(0, found.box.start);
}

export function inputBoxOpen(rawScreen: string, providerId: string): boolean {
  return readInputBox(rawScreen, providerId) !== null;
}

export function isInputEmpty(rawScreen: string, providerId: string): boolean {
  const box = readInputBox(rawScreen, providerId);
  return box !== null && (box.text === "" || box.placeholder);
}

export function hasTypedInput(rawScreen: string, providerId: string): boolean {
  const box = readInputBox(rawScreen, providerId);
  return box !== null && box.text !== "" && !box.placeholder;
}

/** A TUI wraps the text, indents it and turns tabs into spaces; animations draw in braille. */
const visible = (text: string): string =>
  stripAnsi(text).replace(ANIMATION, "").normalize("NFC").replace(/[\s\p{C}\p{M}]/gu, "");
const DRAFT_END = /^$|^─+$/;
/** So many characters of a draft that fills the pane tell it from a dialog. */
const CLIPPED_MIN = 20;

/** True when the box holds `text` and nothing else. Of a draft that is scrolled, only its end can be
 * compared, and only when no line before ends in the same way: else the screen can be an older one.
 * A path in the first line can show as an image, and a command with a hint after it. */
export function showsDraft(rawScreen: string, providerId: string, text: string): boolean {
  const { lines, rawLines } = readScreen(rawScreen);
  const draft = BOX_RULES.get(providerId)?.draft(lines, rawLines);
  if (!draft) return false;
  const isDraftLine = (line: string, i: number) => isIndented(line) || CLAUDE_RULE.test(line) || (i === 0 && CLAUDE_PROMPT.test(line));
  if (draft.clipped ? !lines.every(isDraftLine) : (readInputBox(rawScreen, providerId)?.placeholder ?? true)) return false;

  const wanted = visible(text);
  const endsEarlier = (shown: string): boolean => {
    let end = 0;
    return text.trimEnd().split("\n").slice(0, -1).some((line) => wanted.startsWith(shown, (end += visible(line).length) - shown.length) && end >= shown.length);
  };
  const holds = (shown: string): boolean => {
    if (shown === "") return false;
    if (shown === wanted || (/^\/[\w:.-]+\s*$/.test(text) && shown.startsWith(wanted))) return true;
    if (draft.cut || (draft.clipped && shown.length >= CLIPPED_MIN)) return wanted.endsWith(shown) && !endsEarlier(shown);
    return /^["'~/]/.test(text) && /^\[Image#\d+\]/.test(shown)
      && shown.replace(/^\[Image#\d+\]/, "") === visible(text.replace(/^.*\n?/, ""));
  };
  const first = (draft.rows[0] ?? "").replace(/^[❯›]/, "");
  // Codex marks a scrolled draft with an arrow, which can also be of the text.
  return [first, first.replace(/↑$/, "")].some((start) => {
    const rows = [start, ...draft.rows.slice(1)];
    const ends = rows.flatMap((row, i) => (DRAFT_END.test(row) ? [i] : [])).concat(rows.length);
    return ends.some((end) => holds(visible(rows.slice(0, end).join(""))));
  });
}

/** The user can have written more after it. */
export const startsWithDraft = (rawScreen: string, providerId: string, text: string): boolean =>
  hasTypedInput(rawScreen, providerId) && visible(readInputBox(rawScreen, providerId)!.text).startsWith(visible(text));

/** How many rows of the open box hold `text`, or a part of it from its start on. Null when there is
 * no box, or another text in it. `isRest`: a part from anywhere, after some of it was deleted. */
export function rowsOfOwnText(rawScreen: string, providerId: string, text: string, isRest = false): number | null {
  const box = readInputBox(rawScreen, providerId);
  if (!box) return null;
  if (box.text === "" || box.placeholder) return 0;
  const at = visible(text).indexOf(visible(box.text));
  return at === 0 || (isRest && at > 0) ? box.text.split("\n").length : null;
}

/** The box holds `text`, each space of it too. Of a box that is scrolled only the end can be compared. */
export function holdsExactly(rawScreen: string, providerId: string, text: string): boolean {
  const found = findBox(rawScreen, providerId);
  if (!found || !hasTypedInput(rawScreen, providerId) || !showsDraft(rawScreen, providerId, text)) return false;
  const { rules, box, lines, rawLines } = found;
  if (rules.draft(lines, rawLines).cut) return true;
  const rows = lines.slice(box.start, box.end).map((line) => line.slice(2));
  return showsText({ rows, limit: Math.max(...lines.map(displayWidth)) - 2 - WRAP_SLACK }, text.replace(/[ \t]+$/gm, "").trim());
}

/** Claude: Up in the empty box takes the messages that wait. */
export function offersQueue(rawScreen: string, providerId: string): boolean {
  const box = readInputBox(rawScreen, providerId);
  return providerId === "claude" && box !== null && box.placeholder && box.text.startsWith("Press up to edit queued ");
}

/** A space after the last word closes the popup, which would take the Enter. */
export function closePopup(message: string, providerId: string): string {
  return BOX_RULES.get(providerId)?.popup?.test(message) ? `${message} ` : message;
}

/** Both TUIs put this mark in the input when they have read the file. Without spaces, because a
 * line can break inside one. */
export const imageMarks = (text: string): number =>
  text.replace(/\s+/g, "").match(/\[Image#\d+\]/g)?.length ?? 0;

export function inputImageMarks(rawScreen: string, providerId: string): number {
  const found = findBox(rawScreen, providerId);
  // To the end of the screen: a blank line in the text ends the box of Codex.
  return found ? imageMarks(found.lines.slice(found.box.start).join("")) : 0;
}

export function suggestsReplies(providerId: string): boolean {
  return Boolean(BOX_RULES.get(providerId)?.fixedHints);
}

/** A narrow pane cuts it off with "…", and half a reply is none. */
export function suggestedReply(rawScreen: string, providerId: string): string | null {
  const fixedHints = BOX_RULES.get(providerId)?.fixedHints;
  const box = readInputBox(rawScreen, providerId);
  if (!fixedHints || !box?.placeholder || fixedHints.test(box.text) || box.text.endsWith("…")) return null;
  return box.text;
}
