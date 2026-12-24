/** What the input box of an agent TUI holds, read from a pane capture with its
 *  escape sequences. Text that the user typed and text that the TUI shows in an
 *  empty box (a hint, a suggested reply) differ only in style. A dialog takes the place
 *  of the box, so an open box also says that no dialog has the keys.
 *
 *  Pure and exported: the app server reads one capture through it.
 *  -> See: `doc/main/cli/providers.md#input-box`. */

import { stripAnsi } from "../model.ts";

export interface InputBox {
  text: string;
  /** The TUI wrote the text, not the user: the box is empty. */
  placeholder: boolean;
}

interface Style {
  dim: boolean;
  gray: boolean;
}

interface BoxRules {
  /** Where the box is: the index of its first line and of the line after its text. */
  find(lines: string[], rawLines: string[]): { start: number; end: number } | null;
  isPlaceholder(style: Style): boolean;
  /** Placeholders that suggest no reply. Null: the TUI suggests none at all. */
  fixedHints: RegExp | null;
  /** The end of a text for which a popup opens, also after a paste, and takes the Enter. */
  popup: RegExp | null;
}

const isIndented = (line: string) => /^(\s|$)/.test(line);

/** Claude draws a rule above and below its box, and a dialog takes the place of the
 *  box between them. The rows of a dialog are indented; the prompt is not. */
const CLAUDE_RULE = /^───.*─$/;
/** `!` is the shell mode. */
const CLAUDE_PROMPT = /^[❯!]/;
/** A tall draft scrolls its prompt away, and the rule above says so. */
const CLAUDE_SCROLLED = /^─── ↑ \d+ more ─/;

/** The box of the agents view (Left at an empty prompt) starts a new agent. Its hint is
 *  there while it is empty, and this footer while it holds text. */
const CLAUDE_AGENTS_HINT = /^❯\s+describe a task for a new session/;
const CLAUDE_AGENTS_FOOTER = /(^|· )enter to create( ·|$)/;

function findClaudeBox(lines: string[]): { start: number; end: number } | null {
  const end = lines.findLastIndex((line) => CLAUDE_RULE.test(line));
  const top = lines.slice(0, Math.max(end, 0)).findLastIndex((line) => CLAUDE_RULE.test(line));
  if (top === -1 || !lines.slice(end + 1).every(isIndented)) return null;
  const start = top + 1;
  if (CLAUDE_AGENTS_HINT.test(lines[start]!) || lines.slice(end + 1).some((line) => CLAUDE_AGENTS_FOOTER.test(line))) return null;
  return CLAUDE_PROMPT.test(lines[start]!) || CLAUDE_SCROLLED.test(lines[top]!) ? { start, end } : null;
}

/** The prompt of the Codex box has a style of its own; the selected row of a dialog and
 *  a message in the history share one style with their marker. */
const CODEX_PROMPT = /^(?:\x1b\[[\d;]*m)*[›!]\x1b\[/;
/** Codex colours its box, or draws a rule above and below it when it does not know the
 *  background of the terminal. */
const CODEX_RULE = /^─+$/;

function findCodexBox(lines: string[], rawLines: string[]): { start: number; end: number } | null {
  const start = rawLines.findLastIndex((line) => CODEX_PROMPT.test(line));
  const below = lines.slice(start + 1);
  if (start === -1 || !below.every((line) => isIndented(line) || CODEX_RULE.test(line))) return null;
  // A draft that starts with two blank lines reads as empty.
  const end = below.findIndex((line) => line === "" || CODEX_RULE.test(line));
  return { start, end: end === -1 ? lines.length : start + 1 + end };
}

const BOX_RULES = new Map<string, BoxRules>([
  ["claude", {
    find: findClaudeBox,
    isPlaceholder: (style) => style.dim || style.gray,
    fixedHints: /^(Try "|Press up to edit queued )/,
    popup: null,
  }],
  // Its typed text has an explicit colour of the terminal theme, which can be gray.
  ["codex", { find: findCodexBox, isPlaceholder: (style) => style.dim, fixedHints: null, popup: /(^|\s)[@$]\S*$/ }],
]);

/** The stars that Codex draws around and in the empty box of a new thread. */
const ANIMATION = /[\u2800-\u28ff]/g;

const SGR = /\x1b\[([\d;]*)m/g;

/** Mid grays of the 256-colour table: the ramp and the cube's own. */
function isGrayIndex(index: number): boolean {
  return (index >= 232 && index <= 255) || [8, 59, 102, 145, 188].includes(index);
}

/** The style in effect after the escape sequences of `raw`. */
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

/** What comes before the text. Claude can draw its cursor itself, as a reversed first
 *  character of the text: then the style of the text starts after that one. */
const BEFORE_TEXT = /^(?:\x1b\[[\d;]*m|[\s❯›])*(?:(?<=\x1b\[(?:0;)?(?:[1-5];)*7m(?:\x1b\[[\d;]*m)*)[^\x1b](?:\x1b\[[\d;]*m)+)?/u;

function findBox(rawScreen: string, providerId: string) {
  const rules = BOX_RULES.get(providerId);
  const rawLines = rawScreen.replace(ANIMATION, " ").trimEnd().split("\n");
  const lines = rawLines.map((line) => stripAnsi(line).trimEnd());
  const box = rules?.find(lines, rawLines);
  return rules && box ? { rules, box, lines, rawLines } : null;
}

/** The open input box, or null: a dialog, a picker or another view has the keys. Give
 *  it the visible screen only: in the scrollback an old box can come last. */
export function readInputBox(rawScreen: string, providerId: string): InputBox | null {
  const found = findBox(rawScreen, providerId);
  if (!found) return null;
  const { rules, box, lines, rawLines } = found;

  const text = lines.slice(box.start, box.end)
    .map((line, i) => (i === 0 ? line.replace(/^[❯›]/, "") : line).trim()).join("\n").trim();
  const beforeText = BEFORE_TEXT.exec(rawLines.slice(box.start, box.end).join("\n"))![0];
  return { text, placeholder: text !== "" && rules.isPlaceholder(styleAfter(beforeText)) };
}

/** True when keys go to the input box, whatever it holds. */
export function inputBoxOpen(rawScreen: string, providerId: string): boolean {
  return readInputBox(rawScreen, providerId) !== null;
}

/** True when a box is visible and holds nothing that the user typed. */
export function isInputEmpty(rawScreen: string, providerId: string): boolean {
  const box = readInputBox(rawScreen, providerId);
  return box !== null && (box.text === "" || box.placeholder);
}

/** True when a box is visible and holds text that a send would join. */
export function hasTypedInput(rawScreen: string, providerId: string): boolean {
  const box = readInputBox(rawScreen, providerId);
  return box !== null && box.text !== "" && !box.placeholder;
}

/** The message as it must be typed: a space after the last word closes the popup for it. */
export function closePopup(message: string, providerId: string): string {
  return BOX_RULES.get(providerId)?.popup?.test(message) ? `${message} ` : message;
}

/** Counts what both TUIs put in the input for an image, when they have read its file. A
 *  user can also type such a mark. Without spaces, because a line can break inside one. */
export const imageMarks = (text: string): number =>
  text.replace(/\s+/g, "").match(/\[Image#\d+\]/g)?.length ?? 0;

/** The image marks in the open input box; 0 when no box is open. */
export function inputImageMarks(rawScreen: string, providerId: string): number {
  const found = findBox(rawScreen, providerId);
  // To the end of the screen: a blank line in the text ends the box of Codex.
  return found ? imageMarks(found.lines.slice(found.box.start).join("")) : 0;
}

export function suggestsReplies(providerId: string): boolean {
  return Boolean(BOX_RULES.get(providerId)?.fixedHints);
}

/** The reply that the TUI suggests in its empty box, or null. A pane too narrow for
 *  it cuts it off with "…", and half a reply is none. */
export function suggestedReply(rawScreen: string, providerId: string): string | null {
  const fixedHints = BOX_RULES.get(providerId)?.fixedHints;
  const box = readInputBox(rawScreen, providerId);
  if (!fixedHints || !box?.placeholder || fixedHints.test(box.text) || box.text.endsWith("…")) return null;
  return box.text;
}
