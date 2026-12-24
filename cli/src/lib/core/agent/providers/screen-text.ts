/** Text on the screen of an agent TUI: how it is broken into rows, and whether rows are
 *  exactly a known text. Pure. -> See: `doc/main/cli/prompts.md#dialogs`. */

/** Text that the TUI broke into rows. */
export interface Wrapped {
  rows: string[];
  /** The columns that a row surely has. The TUI can have up to WRAP_SLACK more. */
  limit: number;
}

export const WRAP_SLACK = 3;
const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\u4dbf\u4e00-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}/u;
const ZERO = /[\p{M}\u200b-\u200d\ufe00-\ufe0f]/u;

/** The columns that a text takes in a terminal. */
export function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) width += WIDE.test(char) ? 2 : ZERO.test(char) ? 0 : 1;
  return width;
}

/** True when these rows are exactly `text`. At the end of a row the TUI can have dropped
 *  spaces, or moved some to the next row, but only where the next word did not fit, or cut
 *  a word, but only where the row was full or after a hyphen. */
export function showsText({ rows, limit }: Wrapped, text: string): boolean {
  let rest = text;
  for (const [i, row] of rows.entries()) {
    if (!rest.startsWith(row)) return false;
    rest = rest.slice(row.length);
    if (i === rows.length - 1) break;
    if (rest.startsWith("\n")) {
      rest = rest.slice(1);
      continue;
    }
    const gap = /^ */.exec(rest)![0].length;
    const word = /^\S+/.exec(rest.slice(gap))?.[0];
    if (!word) return false;
    const next = gap > 0 || row.endsWith("-") ? word : [...word][0]!;
    if (displayWidth(row) + gap + displayWidth(next) <= limit) return false;
    const moved = /^ */.exec(rows[i + 1]!)![0].length;
    rest = rest.slice(Math.max(gap - moved, 0));
  }
  return rest === "";
}

export const isBlank = (line: string) => line === "";

/** The lines between the blank lines around them. */
export function trimBlank(lines: string[]): string[] {
  const start = lines.findIndex((line) => !isBlank(line));
  return start === -1 ? [] : lines.slice(start, lines.findLastIndex((line) => !isBlank(line)) + 1);
}

/** The rows of one text whose first row is `first` and whose others start at `indent`.
 *  Null when a line starts further left. */
export function wrapped(first: string, others: string[], indent: number, width: number): Wrapped | null {
  if (others.some((line) => !isBlank(line.slice(0, indent).trim()))) return null;
  return { rows: [first, ...others.map((line) => line.slice(indent))], limit: width - indent - WRAP_SLACK };
}

/** Split `lines` before each line that `starts` a new item. Null when the first does not. */
export function items(lines: string[], starts: RegExp): string[][] | null {
  const found: string[][] = [];
  for (const line of lines) {
    if (starts.test(line)) found.push([line]);
    else if (found.length === 0) return null;
    else found.at(-1)!.push(line);
  }
  return found;
}
