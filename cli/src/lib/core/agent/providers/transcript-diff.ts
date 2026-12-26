import { stripAnsi } from "../model.ts";

interface Counts {
  added: number;
  removed: number;
}

export interface Clipped {
  text: string;
  /** `readChatText` has all of it. */
  isCut?: true;
}

export interface Diff extends Counts, Clipped {
  /** Only of a change of several files. */
  files?: ({ path: string } & Counts)[];
}

const HEAD_MAX = 2500;
const TAIL_MAX = 1500;
const TEXT_MAX = HEAD_MAX + TAIL_MAX;
/** A parser takes a line only, so `whole` sets this for the time of one synchronous call. */
let textMax = TEXT_MAX;
const LINE_HEAD_MAX = 260;
const LINE_TAIL_MAX = 100;

function cut(text: string, headEnd: number, tailStart: number, gap: string): string {
  // Never half of a surrogate pair.
  const from = /[\uD800-\uDBFF]/.test(text[headEnd - 1] ?? "") ? headEnd - 1 : headEnd;
  const to = /[\uDC00-\uDFFF]/.test(text[tailStart] ?? "") ? tailStart + 1 : tailStart;
  return `${text.slice(0, from)}${gap}… [${to - from} characters not shown]${gap}${text.slice(to)}`;
}

/** What `parse` returns has its texts uncut. */
export function whole<T>(parse: () => T): T {
  textMax = Infinity;
  try {
    return parse();
  } finally {
    textMax = TEXT_MAX;
  }
}

export function toolText(raw: string): Clipped {
  const text = stripAnsi(raw);
  return text.length <= textMax ? { text } : { text: cut(text, HEAD_MAX, text.length - TAIL_MAX, "\n"), isCut: true };
}

function fitting(lines: string[], max: number): number {
  let size = 0;
  const over = lines.findIndex((line) => (size += line.length + 1) > max);
  return over === -1 ? lines.length : over;
}

const shorten = (line: string): string =>
  (line.length <= LINE_HEAD_MAX + LINE_TAIL_MAX + 40 ? line : cut(line, LINE_HEAD_MAX, line.length - LINE_TAIL_MAX, ""));

const sizeOf = (lines: string[]): number => lines.reduce((size, line) => size + line.length + 1, -1);

function diffText(lines: string[]): Clipped {
  return sizeOf(lines) <= textMax ? { text: lines.join("\n") } : { text: cutDiff(lines), isCut: true };
}

function cutDiff(lines: string[]): string {
  if (lines.length <= TEXT_MAX) {
    const shown = lines.map(shorten);
    if (sizeOf(shown) <= TEXT_MAX) return shown.join("\n");
  }
  const first = lines.slice(0, HEAD_MAX).map(shorten);
  const last = lines.slice(-TAIL_MAX).map(shorten);
  const head = fitting(first, HEAD_MAX);
  const tail = fitting(last.toReversed(), TAIL_MAX);
  const missing = sizeOf(lines.slice(head, lines.length - tail));
  return [...first.slice(0, head), `… [${missing} characters not shown]`, ...last.slice(last.length - tail)].join("\n");
}

function countsOf(lines: string[]): Counts {
  const count = (sign: string) => lines.filter((line) => line.startsWith(sign)).length;
  return { added: count("+"), removed: count("-") };
}

export const diffOf = (lines: string[]): Diff => ({ ...diffText(lines.map(stripAnsi)), ...countsOf(lines) });

export function diffOfFiles(files: { path: string; heading: string; lines: string[] }[]): Diff {
  return {
    ...diffOf(files.flatMap(({ heading, lines }) => [heading, ...lines])),
    ...(files.length > 1 && { files: files.map(({ path, lines }) => ({ path, ...countsOf(lines) })) }),
  };
}

export function signedLines(content: string, sign: "+" | "-" | ""): string[] {
  return content === "" ? [] : content.replace(/\n$/, "").split("\n").map((line) => sign + line);
}
