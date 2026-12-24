/** The question dialog that an agent TUI shows, read from a capture of the visible pane.
 *
 *  Strict: a dialog is read only when every line of it, from its title to its footer at
 *  the bottom of the pane, fits the grammar. A key goes out only after that and after a
 *  full comparison with what the hook said, so a TUI that changes its words turns the
 *  feature off instead of taking a wrong key.
 *
 *  Pure and exported: the app server reads one capture through it.
 *  -> See: `doc/main/cli/prompts.md#dialogs`. */

import { stripAnsi } from "../model.ts";
import type { PromptQuestion } from "../prompts.ts";

/** Text that the TUI broke into rows. */
export interface Wrapped {
  rows: string[];
  /** The columns that a row surely has. The TUI can have up to WRAP_SLACK more. */
  limit: number;
}

interface DialogBase {
  total: number;
  /** The names of the questions. Null: this TUI does not show them. */
  headers: string[] | null;
  /** How many other questions have an answer. */
  answered: number;
  /** Index of the current row. */
  cursor: number;
  /** What the footer says about the keys. */
  hints: string[];
}

export interface QuestionDialog extends DialogBase {
  kind: "question";
  index: number;
  question: Wrapped;
  multi: boolean;
  /** Without `description`, `label` has both, one after the other. The row after the last
   *  option takes text, and the one after that is the button of a multi select. */
  options: { label: Wrapped; description?: Wrapped; checked: boolean }[];
  /** What the user typed; null when nothing. */
  text: Wrapped | null;
  textChecked: boolean;
  /** Codex: the text field is open. */
  notesOpen: boolean;
  /** Codex goes on without an answer after two minutes, and says so in the last one.
   *  Null: no such time yet. NaN: the pane is too narrow for the number. */
  secondsLeft: number | null;
}

/** Claude: all answers, before they are sent. */
export interface ReviewDialog extends DialogBase {
  kind: "review";
  headers: string[];
  answers: Wrapped[];
}

export type Dialog = QuestionDialog | ReviewDialog;

const WRAP_SLACK = 3;
const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\u4dbf\u4e00-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}/u;
const ZERO = /[\p{M}\u200b-\u200d\ufe00-\ufe0f]/u;

/** The columns that a text takes in a terminal. */
export function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) width += WIDE.test(char) ? 2 : ZERO.test(char) ? 0 : 1;
  return width;
}

/** True when these rows are exactly `text`. At the end of a row the TUI can have dropped
 *  one space, but only where the next word did not fit, or cut a word, but only where the
 *  row was full or after a hyphen. */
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
    rest = rest.slice(gap);
  }
  return rest === "";
}

const isBlank = (line: string) => line === "";

/** The lines between the blank lines around them. */
function trimBlank(lines: string[]): string[] {
  const start = lines.findIndex((line) => !isBlank(line));
  return start === -1 ? [] : lines.slice(start, lines.findLastIndex((line) => !isBlank(line)) + 1);
}

/** The first and the last paragraph, and what is between them. */
function paragraphs(lines: string[]): { first: string[]; body: string[]; last: string[] } | null {
  const block = trimBlank(lines);
  const firstEnd = block.findIndex(isBlank);
  const lastStart = block.findLastIndex(isBlank);
  if (firstEnd === -1) return null;
  return {
    first: block.slice(0, firstEnd), body: trimBlank(block.slice(firstEnd, lastStart)), last: block.slice(lastStart + 1),
  };
}

function readHints(lines: string[], separator: string, lineBreak: string, known: RegExp): string[] | null {
  const hints = lines.map((line) => line.trim()).join(lineBreak).split(separator);
  return lines.every((line) => /^ {2}\S/.test(line)) && hints.every((hint) => known.test(hint)) ? hints : null;
}

/** The rows of one text whose first row is `first` and whose others start at `indent`.
 *  Null when a line starts further left. */
function wrapped(first: string, others: string[], indent: number, width: number): Wrapped | null {
  if (others.some((line) => !isBlank(line.slice(0, indent).trim()))) return null;
  return { rows: [first, ...others.map((line) => line.slice(indent))], limit: width - indent - WRAP_SLACK };
}

/** Split `lines` before each line that `starts` a new item. Null when the first does not. */
function items(lines: string[], starts: RegExp): string[][] | null {
  const found: string[][] = [];
  for (const line of lines) {
    if (starts.test(line)) found.push([line]);
    else if (found.length === 0) return null;
    else found.at(-1)!.push(line);
  }
  return found;
}

// --- Claude -----------------------------------------------------------------

const CLAUDE_RULE = /^───.*─$/;
const CLAUDE_HINT = /^(↑\/↓ to navigate|←\/→ to switch|enter to (select|submit|confirm)|space to toggle|ctrl\+g to edit in [\w .-]+|esc to cancel)$/;
const CLAUDE_ROW = /^ {2}([❯ ]) (\d)\. (.*)$/;
const CLAUDE_CHECKBOX = /^\[([ ✔])\] (.*)$/;
const CLAUDE_BUTTON = /^ {2}([❯ ]) {4}(Submit|Next)$/;
const CLAUDE_TEXT_ROW = "Type something else";
/** The current tab is drawn in reverse video. */
const REVERSE = /\x1b\[(?:1;)?7m/g;
const CURRENT = "\x01";

interface ClaudeTabs {
  headers: string[];
  answered: boolean[];
  /** The tab after the last question is the review. */
  current: number;
}

function readClaudeTabs(lines: string[], rawLines: string[]): ClaudeTabs | null {
  const single = lines.length === 1 ? /^ {2}Ask · (\S.*)$/.exec(lines[0]!) : null;
  if (single) return { headers: [single[1]!], answered: [false], current: 0 };
  const marked = rawLines.map((raw) => stripAnsi(raw.replace(REVERSE, "\u2060")).replaceAll("\u2060", CURRENT).trimEnd());
  if (!/^ {2}Ask {2}|^ {2}Ask \x01/.test(marked[0]!)) return null;
  const tabs = marked.join("  ").trim().replace(/^Ask/, "").trim().split(/\s{2,}/);
  const current = tabs.findIndex((tab) => tab.startsWith(CURRENT));
  const names = tabs.map((tab) => tab.replace(/^\x01\s*/, ""));
  if (current === -1 || names.length < 3 || names.pop() !== "Submit") return null;
  return {
    headers: names.map((name) => name.replace(/ ✔$/, "")), answered: names.map((name) => name.endsWith(" ✔")), current,
  };
}

function readClaudeDialog(lines: string[], rawLines: string[]): Dialog | null {
  // The rule below has the name of the session; a session without a name has none.
  const end = CLAUDE_RULE.test(lines.at(-1) ?? "") ? lines.length - 1 : lines.length;
  const top = lines.slice(0, end).findLastIndex((line) => CLAUDE_RULE.test(line));
  const parts = top !== -1 ? paragraphs(lines.slice(top + 1, end)) : null;
  if (!parts || parts.body.length === 0) return null;
  const titleStart = lines.indexOf(parts.first[0]!, top + 1);
  const tabs = readClaudeTabs(parts.first, rawLines.slice(titleStart, titleStart + parts.first.length));
  const hints = readHints(parts.last, " · ", " ", CLAUDE_HINT) ?? readHints(parts.last, " ·", "", CLAUDE_HINT);
  if (!tabs || !hints) return null;
  const width = displayWidth(lines[top]!);
  const base = {
    total: tabs.headers.length, headers: tabs.headers, hints,
    answered: tabs.answered.filter((done, i) => done && i !== tabs.current).length,
  };
  return tabs.current === tabs.headers.length
    ? readClaudeReview(parts.body, width, base)
    : readClaudeQuestion(parts.body, width, { ...base, index: tabs.current });
}

function readClaudeQuestion(
  body: string[], width: number, base: Omit<DialogBase, "cursor"> & { index: number },
): QuestionDialog | null {
  const rowsStart = body.findIndex((line) => CLAUDE_ROW.test(line));
  const asked = body.slice(0, Math.max(rowsStart, 0));
  // A bar marks a question of more than one row.
  const barred = asked[0]?.startsWith("  │") ?? false;
  if (!(barred ? asked.every((line) => /^ {2}│( |$)/.test(line)) : asked.length === 1 && /^ {2}\S/.test(asked[0]!))) return null;
  const indent = barred ? 4 : 2;
  const question = { rows: asked.map((line) => line.slice(indent)), limit: width - indent - WRAP_SLACK };

  const lines = body.slice(rowsStart);
  // The footer says it: `[ ]` and "Submit" can also be words of a text.
  const multi = base.hints.includes("space to toggle") || base.hints.includes("enter to confirm");
  const button = multi ? CLAUDE_BUTTON.exec(lines.at(-1)!) : null;
  const blocks = items(button ? lines.slice(0, -1) : lines, CLAUDE_ROW);
  const rows = blocks?.map(([first, ...others]) => {
    const [, mark, number, text] = CLAUDE_ROW.exec(first!)!;
    const box = multi ? CLAUDE_CHECKBOX.exec(text!) : null;
    if (multi && !box) return null;
    const shown = wrapped(box ? box[2]! : text!, others, multi ? 11 : 7, width);
    return shown && { shown, number: Number(number), current: mark === "❯", checked: box?.[1] === "✔" };
  });
  if (!rows || rows.length < 2 || !rows.every((row) => row !== null)) return null;
  if (multi && button?.[2] !== (base.total === 1 ? "Submit" : "Next")) return null;
  if (rows.some((row, i) => row.number !== i + 1)) return null;
  const marks = [...rows.map((row) => row.current), ...(button ? [button[1] === "❯"] : [])];
  if (marks.filter(Boolean).length !== 1) return null;

  const typed = rows.pop()!;
  return {
    ...base, kind: "question", question, multi, cursor: marks.indexOf(true),
    options: rows.map((row) => ({ label: row.shown, checked: row.checked })),
    text: typed.shown.rows.join("\n") === CLAUDE_TEXT_ROW ? null : typed.shown,
    textChecked: typed.checked, notesOpen: false, secondsLeft: null,
  };
}

function readClaudeReview(
  body: string[], width: number, base: Omit<DialogBase, "cursor"> & { headers: string[] },
): ReviewDialog | null {
  const buttons = body.slice(-2).map((line) => CLAUDE_ROW.exec(line));
  const cursor = buttons.findIndex((row) => row?.[1] === "❯");
  if (buttons[0]?.[3] !== "Submit answers" || buttons[1]?.[3] !== "Cancel" || cursor === -1) return null;
  const column = Math.max(...base.headers.map(displayWidth)) + 5; // "  " before, ":  " after.
  const blocks = items(trimBlank(body.slice(0, -2)), /^ {2}\S/);
  const answers = blocks?.map(([first, ...others], i) => {
    const name = `  ${base.headers[i]}:`;
    const [label, value] = cutAt(first!, column);
    return label.trimEnd() === name ? wrapped(value, others, column, width) : null;
  });
  if (answers?.length !== base.total || !answers.every((answer) => answer !== null)) return null;
  return { ...base, kind: "review", cursor, answers };
}

/** Split a line at a display column. */
function cutAt(line: string, column: number): [string, string] {
  let left = "";
  for (const char of line) {
    if (displayWidth(left + char) > column) break;
    left += char;
  }
  return [left, line.slice(left.length)];
}

// --- Codex ------------------------------------------------------------------

const CODEX_TITLE = /^ {2}Question (\d+)\/(\d+) \((\d+) unanswered\)(?: · (.+))?$/;
const CODEX_COUNTDOWN = "auto-resolves in ";
const CODEX_HINT = /^(tab to add notes|tab or esc to clear notes|enter to submit (answer|all)|←\/→ to navigate questions|esc to interrupt)$/;
const CODEX_ROW = /^ {2}([› ]) (\d)\. \S/;
export const CODEX_TEXT_ROW = "None of the above";
const CODEX_TEXT_HELP = "Optionally, add details in notes (tab)";
const CODEX_EMPTY_NOTE = "Add notes";
/** It draws rules around an open note when it does not know the background colour.
 *  The lines of the note start further right. */
const CODEX_RULE = /^ {0,2}─+$/;

function readCodexDialog(lines: string[], rawLines: string[]): Dialog | null {
  const start = lines.findLastIndex((line) => CODEX_TITLE.test(line));
  if (start === -1) return null;
  const [, ...title] = CODEX_TITLE.exec(lines[start]!)!;
  const [index, total, unanswered] = title.slice(0, 3).map(Number) as [number, number, number];
  const below = lines.slice(start + 1).map((line) => (CODEX_RULE.test(line) ? "" : line));
  const parts = paragraphs(below);
  const hints = parts && readHints(parts.last, " | ", " | ", CODEX_HINT);
  if (!parts || !hints || index < 1 || index > total) return null;
  const width = Math.max(...rawLines.map((raw) => displayWidth(stripAnsi(raw))));
  const secondsLeft = readCountdown(title[3], displayWidth(lines[start]!) >= width - WRAP_SLACK);
  if (secondsLeft === undefined) return null;

  const noteStart = parts.body.findIndex(isBlank);
  const note = noteStart === -1 ? [] : trimBlank(parts.body.slice(noteStart));
  const rows = readCodexRows(noteStart === -1 ? parts.body : parts.body.slice(0, noteStart), width);
  const typed = note.length === 0 ? null : /^ {2}› /.test(note[0]!) ? wrapped(note[0]!.slice(4), note.slice(1), 4, width) : undefined;
  if (!rows || typed === undefined || (note.length > 0 && !typed) || !parts.first.every((line) => /^ {2}\S/.test(line))) return null;
  return {
    kind: "question", index: index - 1, total, headers: null, answered: total - unanswered, hints, multi: false,
    question: { rows: parts.first.map((line) => line.slice(2)), limit: width - 2 - WRAP_SLACK },
    options: rows.options, cursor: rows.cursor,
    text: typed && typed.rows.join("\n") !== CODEX_EMPTY_NOTE ? typed : null,
    textChecked: false, notesOpen: typed !== null, secondsLeft,
  };
}

/** Undefined when it is something else. A title that fills its row can be cut. */
function readCountdown(text: string | undefined, isFull: boolean): number | null | undefined {
  if (text === undefined) return null;
  const time = /^auto-resolves in (?:(\d+)m )?(\d+)s$/.exec(text);
  if (time) return Number(time[1] ?? 0) * 60 + Number(time[2]);
  return isFull && (CODEX_COUNTDOWN.startsWith(text) || /^auto-resolves in \d+m?( \d*)?$/.test(text)) ? NaN : undefined;
}

/** Labels at the left, descriptions in a column at the right. */
function readCodexRows(lines: string[], width: number): Pick<QuestionDialog, "options" | "cursor"> | null {
  const blocks = items(lines, CODEX_ROW);
  const last = blocks?.at(-1)?.[0];
  const beforeHelp = last && /^( {2}[› ] \d\. None of the above {2,})Optionally/.exec(last)?.[1];
  if (!blocks || !beforeHelp) return null;
  const column = displayWidth(beforeHelp);
  const rows = blocks.map((block) => {
    const cells = block.map((line) => cutAt(line, column));
    // Two spaces at least are between the columns.
    if (cells.some(([left, right]) => (right !== "" && !left.endsWith("  ")) || right.startsWith(" "))) return null;
    const labels = cells.map(([left]) => left.trimEnd()).filter((left, i) => i === 0 || left !== "");
    const descriptions = cells.map(([, right]) => right);
    const label = wrapped(labels[0]!.slice(7), labels.slice(1), 7, column - 2);
    const description = { rows: descriptions.slice(0, descriptions.findLastIndex((row) => row !== "") + 1), limit: width - column - WRAP_SLACK };
    return label && { label, description, checked: false };
  });
  const marks = blocks.map(([first]) => first![2] === "›");
  const numbered = blocks.every(([first], i) => Number(first![4]) === i + 1);
  if (!rows.every((row) => row !== null) || !numbered || marks.filter(Boolean).length !== 1) return null;
  const textRow = rows.pop()!;
  if (rows.length === 0 || !showsText(textRow.label, CODEX_TEXT_ROW) || !showsText(textRow.description, CODEX_TEXT_HELP)) return null;
  return { options: rows, cursor: marks.indexOf(true) };
}

// --- Both -------------------------------------------------------------------

const READERS = new Map([["claude", readClaudeDialog], ["codex", readCodexDialog]]);

/** The dialog that has the keys, or null: there is none, or it is not a known one. Give it
 *  the visible screen only, with its escape sequences. */
export function readDialog(rawScreen: string, providerId: string): Dialog | null {
  const rawLines = rawScreen.replace(/\n+$/, "").split("\n");
  const lines = rawLines.map((line) => stripAnsi(line).trimEnd());
  const end = lines.findLastIndex((line) => !isBlank(line)) + 1;
  return READERS.get(providerId)?.(lines.slice(0, end), rawLines.slice(0, end)) ?? null;
}

/** True when the dialog is one of these questions, or their review, word for word. */
export function showsQuestions(dialog: Dialog, questions: PromptQuestion[]): boolean {
  if (dialog.total !== questions.length) return false;
  if (dialog.headers && dialog.headers.some((header, i) => header !== questions[i]!.header)) return false;
  if (dialog.kind === "review") return true;
  const { question, options, multiSelect } = questions[dialog.index]!;
  return multiSelect === dialog.multi && showsText(dialog.question, question)
    && options.length === dialog.options.length && options.every(({ label, description }, i) => {
      const shown = dialog.options[i]!;
      return shown.description
        ? showsText(shown.label, label) && (description === "" ? shown.description.rows.length === 0 : showsText(shown.description, description))
        : showsText(shown.label, description === "" ? label : `${label}\n${description}`);
    });
}

/** Nobody answered, checked or typed anything yet. The current row can be any. */
export function isUntouched(dialog: Dialog): boolean {
  return dialog.kind === "question" && dialog.index === 0 && dialog.answered === 0
    && dialog.text === null && !dialog.textChecked && !dialog.notesOpen && !dialog.options.some((option) => option.checked);
}

/** Text that the screen cannot tell from an empty field. */
export const isPlaceholderText = (text: string): boolean => [CLAUDE_TEXT_ROW, CODEX_EMPTY_NOTE].includes(text);
