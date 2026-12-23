/** File edits of a provider log as one unified text with its line counts. Pure:
 *  the record shapes stay in `transcript-items.ts`. */

import { stripAnsi } from "../model.ts";

export interface Diff {
  /** Heading, `@@`, context, `+` and `-` lines. Long ones miss their middle. */
  text: string;
  added: number;
  removed: number;
}

const HEAD_MAX = 2500;
const TAIL_MAX = 1500;
const DIFF_LINE_MAX = 400;

/** The first and the last part of `text`, cut where `headEnd` and `tailStart` say,
 *  with the count of what is missing between them. */
function clipMiddle(text: string, headEnd: number, tailStart: number): string {
  if (text.length <= HEAD_MAX + TAIL_MAX) return text;
  return `${text.slice(0, headEnd)}\n… [${tailStart - headEnd} characters not shown]\n${text.slice(tailStart)}`;
}

/** Tool text without ANSI, clipped in the middle: an error is often at the end. */
export function toolText(raw: string): string {
  const text = stripAnsi(raw);
  // Never half of a surrogate pair.
  const headEnd = /[\uD800-\uDBFF]/.test(text[HEAD_MAX - 1] ?? "") ? HEAD_MAX - 1 : HEAD_MAX;
  const tail = text.length - TAIL_MAX;
  return clipMiddle(text, headEnd, /[\uDC00-\uDFFF]/.test(text[tail] ?? "") ? tail + 1 : tail);
}

/** A diff of `lines`, each with its sign. A heading or `@@` line has another first
 *  character than the lines that it is about. */
export function diffOf(lines: string[]): Diff {
  const count = (sign: string) => lines.filter((line) => line.startsWith(sign)).length;
  const text = lines
    .map(stripAnsi)
    .map((line) => (line.length > DIFF_LINE_MAX ? `${line.slice(0, DIFF_LINE_MAX - 1)}…` : line))
    .join("\n");
  // At line ends, so that each line keeps its sign. No line is as long as a part.
  const headEnd = text.lastIndexOf("\n", HEAD_MAX);
  const tailStart = text.indexOf("\n", text.length - TAIL_MAX) + 1;
  return { text: clipMiddle(text, headEnd, tailStart), added: count("+"), removed: count("-") };
}

/** The lines of `content`, each after `sign`; hunks have their signs already. */
export function signedLines(content: string, sign: "+" | "-" | ""): string[] {
  return content === "" ? [] : content.replace(/\n$/, "").split("\n").map((line) => sign + line);
}
