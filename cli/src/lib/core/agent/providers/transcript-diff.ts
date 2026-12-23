/** Long tool text, and file edits as one unified text with its line counts. Pure: the
 *  record shapes stay in `transcript-items.ts`. */

import { stripAnsi } from "../model.ts";

export interface Diff {
  /** Heading, `@@`, context, `+` and `-` lines. A long one misses its middle. */
  text: string;
  added: number;
  removed: number;
}

const HEAD_MAX = 2500;
const TAIL_MAX = 1500;
const TEXT_MAX = HEAD_MAX + TAIL_MAX;
const LINE_HEAD_MAX = 260;
const LINE_TAIL_MAX = 100;

/** `text` without what is between the two offsets, with the count of it in its place. */
function cut(text: string, headEnd: number, tailStart: number, gap: string): string {
  // Never half of a surrogate pair.
  const from = /[\uD800-\uDBFF]/.test(text[headEnd - 1] ?? "") ? headEnd - 1 : headEnd;
  const to = /[\uDC00-\uDFFF]/.test(text[tailStart] ?? "") ? tailStart + 1 : tailStart;
  return `${text.slice(0, from)}${gap}… [${to - from} characters not shown]${gap}${text.slice(to)}`;
}

/** Tool text without ANSI, cut in the middle: an error is often at the end. */
export function toolText(raw: string): string {
  const text = stripAnsi(raw);
  return text.length <= TEXT_MAX ? text : cut(text, HEAD_MAX, text.length - TAIL_MAX, "\n");
}

/** How many of `lines` fit into `max` characters. */
function fitting(lines: string[], max: number): number {
  let size = 0;
  const over = lines.findIndex((line) => (size += line.length + 1) > max);
  return over === -1 ? lines.length : over;
}

/** The first and the last lines, so that each keeps its sign. Long lines are cut first,
 *  and are then shorter than each part. The count is that of the original lines. */
function diffText(lines: string[]): string {
  const whole = lines.join("\n");
  if (whole.length <= TEXT_MAX) return whole;
  const shown = lines.map((line) => (line.length <= LINE_HEAD_MAX + LINE_TAIL_MAX + 40
    ? line
    : cut(line, LINE_HEAD_MAX, line.length - LINE_TAIL_MAX, "")));
  if (shown.join("\n").length <= TEXT_MAX) return shown.join("\n");
  const head = fitting(shown, HEAD_MAX);
  const tail = lines.length - fitting(shown.toReversed(), TAIL_MAX);
  const missing = lines.slice(head, tail).join("\n").length;
  return [...shown.slice(0, head), `… [${missing} characters not shown]`, ...shown.slice(tail)].join("\n");
}

/** A diff of `lines`, each with its sign. A heading or `@@` line has another first
 *  character than the lines that it is about. */
export function diffOf(lines: string[]): Diff {
  const count = (sign: string) => lines.filter((line) => line.startsWith(sign)).length;
  return { text: diffText(lines.map(stripAnsi)), added: count("+"), removed: count("-") };
}

/** The lines of `content`, each after `sign`; hunks have their signs already. */
export function signedLines(content: string, sign: "+" | "-" | ""): string[] {
  return content === "" ? [] : content.replace(/\n$/, "").split("\n").map((line) => sign + line);
}
