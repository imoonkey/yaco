/** -> See: `doc/main/cli/prompts.md#dialogs` */

export interface Wrapped {
  rows: string[];
  limit: number;
}

export const WRAP_SLACK = 3;
const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\u4dbf\u4e00-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}/u;
const ZERO = /[\p{M}\u200b-\u200d\ufe00-\ufe0f]/u;

export function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) width += WIDE.test(char) ? 2 : ZERO.test(char) ? 0 : 1;
  return width;
}

const CELLS = /\x1b\][\s\S]*?(?:\x07|\x1b\\)|\x1b\[[\d;:?]*[A-Za-z]|[\s\S]/gu;
const PANE_EDGE = "│";

/** Claude shows the changed files in a pane beside a dialog, with an edge in the same column of
 * each row. The colors of the pane stay: tmux writes only what changes from cell to cell. */
export function withoutSidePane(rawScreen: string): string {
  const rows = rawScreen.replace(/\n$/, "").split("\n");
  if (!rows.every((row) => row.includes(PANE_EDGE))) return rawScreen;
  const cells = rows.map((row) => {
    let column = 0;
    return row.match(CELLS)!.map((text) => {
      const cell = { text, column, isShown: !text.startsWith("\x1b") };
      if (cell.isShown) column += displayWidth(text);
      return cell;
    });
  });
  const edge = cells[0]!.find(({ text, column }) => text === PANE_EDGE
    && cells.every((row) => row.some((cell) => cell.text === PANE_EDGE && cell.column === column)))?.column;
  if (edge === undefined) return rawScreen;
  const left = cells.map((row) => row.filter(({ column, isShown }) => !isShown || column < edge).map(({ text }) => text).join(""));
  return `${left.join("\n")}\n`;
}

/** At the end of a row the TUI can have dropped one space or moved it to the next row, but only
 * where the next word did not fit. It cuts a word only where the row was full, or after a
 * hyphen. */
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
    const gap = rest.startsWith(" ") ? 1 : 0;
    const word = /^\S+/.exec(rest.slice(gap))?.[0];
    if (!word) return false;
    const next = gap === 1 || row.endsWith("-") ? word : [...word][0]!;
    if (displayWidth(row) + gap + displayWidth(next) <= limit) return false;
    if (!rows[i + 1]!.startsWith(" ")) rest = rest.slice(gap);
  }
  return rest === "";
}

export const CLAUDE_RULE = /^───.*─$/;
export const CLAUDE_FRAME = /^╌+$/;
export const CLAUDE_ROW = /^ ([❯ ]) (\d)\. (.*)$/;
export const CLAUDE_HIDDEN_PART = /^ ↑ \d+ more lines$/;

export const isBlank = (line: string) => line === "";

export function trimBlank(lines: string[]): string[] {
  const start = lines.findIndex((line) => !isBlank(line));
  return start === -1 ? [] : lines.slice(start, lines.findLastIndex((line) => !isBlank(line)) + 1);
}

export function wrapped(first: string, others: string[], indent: number, width: number): Wrapped | null {
  if (others.some((line) => !isBlank(line.slice(0, indent).trim()))) return null;
  return { rows: [first, ...others.map((line) => line.slice(indent))], limit: width - indent - WRAP_SLACK };
}

export function items(lines: string[], starts: RegExp): string[][] | null {
  const found: string[][] = [];
  for (const line of lines) {
    if (starts.test(line)) found.push([line]);
    else if (found.length === 0) return null;
    else found.at(-1)!.push(line);
  }
  return found;
}
