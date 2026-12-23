/** What the input box of an agent TUI holds, read from a pane capture with its
 *  escape sequences. Text that the user typed and text that the TUI shows in an
 *  empty box (a hint, a suggested reply) differ only in style.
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
  prompt: RegExp;
  /** The first line below the box. Codex draws no border, so a draft of it that
   *  starts with two blank lines reads as empty. */
  end: RegExp;
  isPlaceholder(style: Style): boolean;
  /** Placeholders that suggest no reply. Null: the TUI suggests none at all. */
  fixedHints: RegExp | null;
  /** The end of a text for which a popup opens, also after a paste, and takes the Enter. */
  popup: RegExp | null;
}

const BOX_RULES = new Map<string, BoxRules>([
  ["claude", {
    prompt: /^❯/,
    end: /^[^ ]/,
    isPlaceholder: (style) => style.dim || style.gray,
    fixedHints: /^(Try "|Press up to edit queued )/,
    popup: null,
  }],
  // Its typed text has an explicit colour of the terminal theme, which can be gray.
  // A menu row (`› 1. Yes`) reads as typed text, so an open menu is an occupied box.
  ["codex", { prompt: /^›/, end: /^$/, isPlaceholder: (style) => style.dim, fixedHints: null, popup: /(^|\s)[@$]\S*$/ }],
]);

/** The stars that Codex draws around and in the empty box of a new thread. */
const ANIMATION = /[\u2800-\u28ff]/g;

/** The live screen: a prompt further up is history. */
const WINDOW_LINES = 40;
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

/** The input box on the screen, or null when none is visible. */
export function readInputBox(rawPane: string, providerId: string): InputBox | null {
  const rules = BOX_RULES.get(providerId);
  if (!rules) return null;
  const rawLines = rawPane.replace(ANIMATION, " ").trimEnd().split("\n").slice(-WINDOW_LINES);
  const lines = rawLines.map(stripAnsi);
  const at = lines.findLastIndex((line) => rules.prompt.test(line));
  if (at === -1) return null;

  const below = lines.slice(at + 1).findIndex((line) => rules.end.test(line.trimEnd()));
  const end = below === -1 ? lines.length : at + 1 + below;
  const text = [lines[at]!.replace(rules.prompt, ""), ...lines.slice(at + 1, end)]
    .map((line) => line.trim()).join("\n").trim();
  const beforeText = /^(?:\x1b\[[\d;]*m|[\s❯›])*/.exec(rawLines.slice(at, end).join("\n"))![0];
  return { text, placeholder: text !== "" && rules.isPlaceholder(styleAfter(beforeText)) };
}

/** True when a box is visible and holds nothing that the user typed. */
export function isInputEmpty(rawPane: string, providerId: string): boolean {
  const box = readInputBox(rawPane, providerId);
  return box !== null && (box.text === "" || box.placeholder);
}

/** True when a box is visible and holds text that a send would join. */
export function hasTypedInput(rawPane: string, providerId: string): boolean {
  const box = readInputBox(rawPane, providerId);
  return box !== null && box.text !== "" && !box.placeholder;
}

/** The message as it must be typed: a space after the last word closes the popup for it. */
export function closePopup(message: string, providerId: string): string {
  return BOX_RULES.get(providerId)?.popup?.test(message) ? `${message} ` : message;
}

/** What both TUIs put in the input for an image, when they have read its file. */
const IMAGE_MARK = /\[Image#\d+\]/g;
/** Without spaces, because a line can break inside a mark. */
const lastMarks = (text: string, run: RegExp): number =>
  text.replace(/\s+/g, "").match(run)?.at(-1)?.match(IMAGE_MARK)?.length ?? 0;

/** How many image marks stand in a row at the end of the input on the screen. */
export function attachedImages(rawPane: string, providerId: string): number {
  const rules = BOX_RULES.get(providerId);
  if (!rules) return 0;
  const lines = rawPane.trimEnd().split("\n").slice(-WINDOW_LINES).map(stripAnsi);
  // Not `readInputBox`: a blank line in the text ends the box of Codex.
  const input = lines.slice(Math.max(lines.findLastIndex((line) => rules.prompt.test(line)), 0));
  return lastMarks(input.join(""), /(?:\[Image#\d+\])+/g);
}

/** The same for a message that has such marks as text. */
export const typedMarks = (message: string): number => lastMarks(message, /(?:\[Image#\d+\])+$/g);

export function suggestsReplies(providerId: string): boolean {
  return Boolean(BOX_RULES.get(providerId)?.fixedHints);
}

/** The reply that the TUI suggests in its empty box, or null. A pane too narrow for
 *  it cuts it off with "…", and half a reply is none. */
export function suggestedReply(rawPane: string, providerId: string): string | null {
  const fixedHints = BOX_RULES.get(providerId)?.fixedHints;
  const box = readInputBox(rawPane, providerId);
  if (!fixedHints || !box?.placeholder || fixedHints.test(box.text) || box.text.endsWith("…")) return null;
  return box.text;
}
