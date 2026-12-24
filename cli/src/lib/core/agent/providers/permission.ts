/** The permission dialog that an agent TUI shows, read from a capture of the visible pane,
 *  and its comparison with what the hook said.
 *
 *  Strict, as `dialog.ts`: a key here lets a command run. All that is not known, not
 *  complete or not equal gives no match, and then the user answers in Terminal.
 *
 *  Pure and exported: the app server reads one capture through it.
 *  -> See: `doc/main/cli/prompts.md#permissions`. */

import { basename, resolve } from "node:path";
import { stripAnsi } from "../model.ts";
import type { PromptPermission, PromptRecord } from "../prompts.ts";
import { displayWidth, isBlank, items, showsText, trimBlank, WRAP_SLACK, type Wrapped } from "./screen-text.ts";

interface ShownText extends Wrapped {
  /** Claude: has a bar. A text without one has no line break of its own. */
  isBarred?: boolean;
}

type Shown =
  | { kind: "command"; command: ShownText; description: ShownText | null }
  | { kind: "write"; path: string; content: string }
  | { kind: "edit"; path: string; before: string; after: string };

export interface PermissionDialog {
  shown: Shown;
  /** The subagent that asks, with its type when the TUI shows that. Null: the main agent. */
  asker: { type?: string } | null;
  /** What the TUI itself says about the request. */
  warning?: string;
  /** The title and what is asked, without spaces. */
  compact: string;
  /** Yes, once, with any current row. Enter would take the current row. */
  allowKey: "1" | "y";
}

// --- What the hook said -------------------------------------------------------

/** All but the line break that does not show, or that looks like a plain space, and a space
 *  at the end of a line. */
const HIDDEN = /(?!\n)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|(?! )\p{Zs}| (?=\n|$)/u;

/** The fields of each tool that Chat knows. Another one could change what the call does. */
const COMMAND_FIELDS = ["command", "description", "timeout", "run_in_background", "sandbox_permissions"];
const WRITE_FIELDS = ["file_path", "content"];
const EDIT_FIELDS = ["file_path", "old_string", "new_string", "replace_all"];

/** The request of a tool call. Null: Chat cannot show all of it, so it needs Terminal. */
export function permissionOf(tool: string, input: unknown): PromptPermission | null {
  const fields = (input ?? {}) as Record<string, unknown>;
  const has = (known: string[], texts: string[]) =>
    Object.keys(fields).every((field) => known.includes(field))
    && texts.every((field) => typeof fields[field] === "string" && !HIDDEN.test(fields[field]));
  const { timeout, run_in_background: background } = fields;
  const { command, description, sandbox_permissions: sandbox, file_path: path, content, old_string: before, new_string: after } = fields as Record<string, string>;
  if (tool === "Bash" && has(COMMAND_FIELDS, ["command", ...(description === undefined ? [] : ["description"])])) {
    // The screen does not show the blank lines around a text.
    if (!command || [command, description].some((text) => text !== text?.trim())) return null;
    if (sandbox !== undefined && sandbox !== "require_escalated") return null;
    if (!["undefined", "number"].includes(typeof timeout) || !["undefined", "boolean"].includes(typeof background)) return null;
    return {
      kind: "command", command, ...(description === undefined ? {} : { description }),
      ...(background ? { background } : {}), ...(timeout === undefined ? {} : { timeoutMs: timeout as number }),
    } as PromptPermission;
  }
  if (tool === "Write" && has(WRITE_FIELDS, WRITE_FIELDS)) return { kind: "write", path: path!, content: content! };
  if (tool === "Edit" && has(EDIT_FIELDS, EDIT_FIELDS.slice(0, 3)) && !fields["replace_all"] && before) {
    return { kind: "edit", path: path!, before, after: after! };
  }
  return null;
}

// --- Both ---------------------------------------------------------------------

/** The lines between blank lines, as blocks. */
function blocksOf(lines: string[]): string[][] {
  const blocks: string[][] = [[]];
  for (const line of lines) {
    if (isBlank(line)) blocks.push([]);
    else blocks.at(-1)!.push(line);
  }
  return blocks.filter((block) => block.length > 0);
}

/** Text without what a TUI adds or drops at the end of a row. */
const compact = (text: string) => text.replace(/[\s│]/g, "");

const joined = (lines: string[]) => lines.map((line) => line.trim()).join(" ");

/** The texts of the numbered rows. Null when a line or a number does not fit, or when not
 *  exactly one row is the current one. */
function readRows(lines: string[], start: RegExp, indent: number): string[] | null {
  const rows = items(lines, start)?.map(([first, ...others]) => {
    const [, mark, number, text] = start.exec(first!)!;
    const fits = others.every((line) => isBlank(line.slice(0, indent).trim()) && !isBlank(line));
    return fits ? { text: [text!, joined(others)].filter(Boolean).join(" "), number: Number(number), current: mark !== " " } : null;
  });
  if (!rows || !rows.every((row) => row !== null)) return null;
  const isNumbered = rows.every((row, i) => row.number === i + 1);
  return isNumbered && rows.filter((row) => row.current).length === 1 ? rows.map((row) => row.text) : null;
}

/** The first row allows once, the last one denies, and those between allow more. Codex names
 *  a key for each: no other row can have the key of the first or the last. */
const isKnown = (rows: string[] | null, yes: string, no: string) =>
  rows !== null && rows.length >= 2 && rows[0] === yes && rows.at(-1) === no
  && rows.slice(1, -1).every((row) => row.startsWith("Yes, and ") && !/\((y|esc)\)/.test(row));

// --- Claude -------------------------------------------------------------------

const CLAUDE_RULE = /^───.*─$/;
const CLAUDE_FRAME = /^╌+$/;
const CLAUDE_ROW = /^ ([❯ ]) (\d)\. (.*)$/;
const CLAUDE_TITLE = /^(Bash command|Create file|Edit file)(?: · from the (.+) agent)?$/;
const CLAUDE_HINTS = [
  "tab to amend", "ctrl+x r to report unwanted prompt", "ctrl+x ctrl+k twice to stop background agents", "esc to cancel",
];
/** Above the footer, when the pane is too small for the dialog. */
const CLAUDE_HIDDEN_PART = /^ ↑ \d+ more lines$/;
const CLAUDE_NO_DESCRIPTION = "Run shell command";
/** One line of a file, with its number. A line that wraps has a row without one. */
const CLAUDE_FILE_LINE = /^ +\d+(?: (.*))?$/;
const CLAUDE_DIFF_LINE = /^ +\d+(?: ([ +-])(.*))?$/;

/** A narrow pane cuts a hint, but never the one that a key needs. */
const isClaudeHint = (hint: string) =>
  CLAUDE_HINTS.includes(hint) || (hint.endsWith("…") && CLAUDE_HINTS.some((known) => known.startsWith(hint.slice(0, -1))));

/** What stands at the right of the title. */
const isTitleNote = (note: string) => /^\d+ of \d+$/.test(note) || isClaudeHint(note);

function isClaudeFooter(lines: string[]): boolean {
  const hints = joined(lines).split(" · ");
  return lines.every((line) => /^ \S/.test(line)) && hints.every(isClaudeHint) && hints.includes("esc to cancel");
}

/** What is above the last lines of a dialog is not compared, so it can be of any tool. */
function asksClaude(lines: string[]): boolean {
  const block = CLAUDE_RULE.test(lines.at(-1) ?? "") ? lines.slice(0, -1) : lines;
  const start = block.findLastIndex((line) => CLAUDE_ROW.exec(line)?.[2] === "1");
  const above = block.slice(0, Math.max(start, 0));
  const below = block.slice(start);
  const rowsEnd = below.findIndex((line) => !CLAUDE_ROW.test(line) && !/^ {6}\S/.test(line));
  const footer = trimBlank(below.slice(rowsEnd));
  if (CLAUDE_HIDDEN_PART.test(footer[0] ?? "")) footer.shift();
  return start !== -1 && rowsEnd !== -1 && isClaudeFooter(footer)
    && isKnown(readRows(below.slice(0, rowsEnd), CLAUDE_ROW, 6), "Yes", "No")
    && /^ \S.*\?$/.test(above.at(-1) ?? "") && above.some((line) => CLAUDE_RULE.test(line) || CLAUDE_FRAME.test(line));
}

function readClaude(lines: string[]): PermissionDialog | null {
  // The rule below has the name of the session; a session without a name has none.
  const end = CLAUDE_RULE.test(lines.at(-1) ?? "") ? lines.length - 1 : lines.length;
  const top = lines.slice(0, end).findLastIndex((line) => CLAUDE_RULE.test(line));
  if (top === -1) return null;
  const block = lines.slice(top + 1, end);
  const [frame, frameEnd] = [block.findIndex((line) => CLAUDE_FRAME.test(line)), block.findLastIndex((line) => CLAUDE_FRAME.test(line))];
  const below = block.slice(frameEnd + 1);
  const rowsStart = below.findIndex((line) => CLAUDE_ROW.test(line));
  const rowsEnd = below.findIndex((line, i) => i > rowsStart && isBlank(line));
  if (frame === -1 || frame === frameEnd || rowsStart === -1 || rowsEnd === -1) return null;

  const head = below.slice(0, rowsStart);
  if (!head.every((line) => isBlank(line) || /^ \S/.test(line)) || !isClaudeFooter(trimBlank(below.slice(rowsEnd)))) return null;
  if (!isKnown(readRows(below.slice(rowsStart, rowsEnd), CLAUDE_ROW, 6), "Yes", "No")) return null;

  const title = readClaudeTitle(trimBlank(block.slice(0, frame)));
  const warnings = blocksOf(head).map(joined);
  const question = warnings.pop();
  const width = displayWidth(lines[top]!);
  const shown = title && readClaudeShown(title, block.slice(frame + 1, frameEnd), width);
  if (!shown || question !== claudeQuestion(shown)) return null;
  return {
    compact: compact(block.slice(0, frameEnd).join("\n")),
    shown, asker: title.agent === undefined ? null : { type: title.agent }, allowKey: "1",
    ...(warnings.length > 0 ? { warning: warnings.join("\n") } : {}),
  };
}

interface ClaudeTitle {
  name: string;
  agent?: string;
  /** The description of a command, or the path of a file. */
  below: string[];
}

function readClaudeTitle(lines: string[]): ClaudeTitle | null {
  const [first = "", ...rest] = lines;
  // The rest of a title that wraps stands under its second part.
  const more = rest.findIndex((line) => !/^ {5,}\S/.test(line));
  const [left, ...notes] = first.trim().split(/ {2,}/);
  const match = CLAUDE_TITLE.exec(joined([left!, ...rest.slice(0, Math.max(more, 0))]));
  if (!match || more === -1 || notes.length > 1 || !(notes[0]?.split(" · ") ?? []).every(isTitleNote)) return null;
  return { name: match[1]!, ...(match[2] ? { agent: match[2] } : {}), below: rest.slice(more) };
}

/** Text in the dialog. A bar marks what had several rows when the dialog opened. */
function claudeText(lines: string[], width: number): ShownText | null {
  const isBarred = lines[0]?.startsWith(" │") ?? false;
  const indent = isBarred ? 3 : 1;
  if (lines.length === 0 || !lines.every((line) => (isBarred ? /^ │( |$)/ : /^ /).test(line))) return null;
  return { rows: lines.map((line) => line.slice(indent)), limit: width - indent - WRAP_SLACK, isBarred };
}

function readClaudeShown({ name, below }: ClaudeTitle, content: string[], width: number): Shown | null {
  if (name === "Bash command") {
    const [command, description] = [claudeText(content, width), claudeText(below, width)];
    return command && description && { kind: "command", command, description };
  }
  if (below.length !== 1 || !/^ \S/.test(below[0]!)) return null;
  const path = below[0]!.slice(1);
  if (name === "Create file") {
    const rows = content.map((line) => CLAUDE_FILE_LINE.exec(line));
    return rows.every((row) => row !== null) ? { kind: "write", path, content: rows.map((row) => row[1] ?? "").join("\n") } : null;
  }
  const rows = content.map((line) => CLAUDE_DIFF_LINE.exec(line));
  if (!rows.every((row) => row !== null)) return null;
  const side = (other: string) => rows.filter(([, sign]) => sign !== other).map(([, , text]) => text ?? "").join("\n");
  return { kind: "edit", path, before: side("+"), after: side("-") };
}

function claudeQuestion(shown: Shown): string {
  if (shown.kind === "command") return "Do you want to proceed?";
  const name = basename(shown.path);
  return shown.kind === "write" ? `Do you want to create ${name}?` : `Do you want to make this edit to ${name}?`;
}

// --- Codex --------------------------------------------------------------------

const CODEX_TITLE = "Would you like to run the following command?";
const CODEX_TITLE_START = "  Would you like to run the following";
const CODEX_ROW = /^([› ]) (\d)\. (.*)$/;
const CODEX_FOOTER = "Press enter to confirm or esc to cancel";
const CODEX_THREAD_FOOTER = `${CODEX_FOOTER} or o to open thread`;
/** A command that does not fit ends with this row. */
const CODEX_HIDDEN_PART = /^\[… \d+ lines\]/;

/** The rows and the footer at the end of the lines. */
function readCodexEnd(lines: string[]): { rowsStart: number; footer: string } | null {
  const rowsStart = lines.findLastIndex((line) => CODEX_ROW.exec(line)?.[2] === "1");
  const below = lines.slice(Math.max(rowsStart, 0));
  const footerStart = below.findIndex((line) => /^ {2}Press /.test(line));
  const rows = readRows(trimBlank(below.slice(0, Math.max(footerStart, 0))), CODEX_ROW, 5);
  if (rowsStart === -1 || !isKnown(rows, "Yes, proceed (y)", "No, and tell Codex what to do differently (esc)")) return null;
  return { rowsStart, footer: joined(below.slice(footerStart)) };
}

/** As `asksClaude`. */
function asksCodex(lines: string[]): boolean {
  const end = readCodexEnd(lines);
  return end !== null && [CODEX_FOOTER, CODEX_THREAD_FOOTER].includes(end.footer)
    && lines.slice(0, end.rowsStart).some((line) => /^ {2}Would you like to /.test(line));
}

function readCodex(lines: string[], rawLines: string[]): PermissionDialog | null {
  const end = readCodexEnd(lines);
  if (!end) return null;
  const { rowsStart, footer } = end;
  const start = lines.slice(0, rowsStart).findLastIndex((line) => line.startsWith(CODEX_TITLE_START));
  // A command can have the words of a dialog in it: then it is not known where this one starts.
  if (start === -1 || lines.filter((line) => line.startsWith(CODEX_TITLE_START)).length > 1) return null;

  const block = lines.slice(start, rowsStart);
  const commandStart = block.findIndex((line) => line.startsWith("  $ "));
  if (commandStart === -1 || !block.every((line) => /^( {2}|$)/.test(line))) return null;
  const limit = Math.max(...rawLines.map((raw) => displayWidth(stripAnsi(raw)))) - 2 - WRAP_SLACK;
  const text = (part: string[]): Wrapped => ({ rows: part.map((line) => line.slice(2)), limit });
  const command = text(trimBlank(block.slice(commandStart)));
  if (command.rows.some((row) => CODEX_HIDDEN_PART.test(row))) return null;

  const parts = blocksOf(block.slice(0, commandStart));
  const take = (name: string) => (parts[0]?.[0]!.startsWith(`  ${name}: `) ? parts.shift()! : null);
  if (joined(parts.shift() ?? []) !== CODEX_TITLE) return null;
  const thread = take("Thread");
  const environment = take("Environment");
  const reason = take("Reason");
  if (parts.length > 0 || joined(environment ?? []) !== "Environment: local") return null;
  if (footer !== (thread ? CODEX_THREAD_FOOTER : CODEX_FOOTER)) return null;
  return {
    compact: compact(block.join("\n")),
    shown: { kind: "command", command, description: reason && text(reason) }, asker: thread && {}, allowKey: "y",
  };
}

// --- Compare ------------------------------------------------------------------

function linesOf(rawScreen: string): { lines: string[]; rawLines: string[] } {
  const rawLines = rawScreen.trimEnd().split("\n");
  return { rawLines, lines: rawLines.map((line) => stripAnsi(line).trimEnd()) };
}

/** True when a permission dialog of any tool has the keys. It says nothing about the
 *  request, so no key can go out on it. */
export function asksPermission(rawScreen: string, providerId: string): boolean {
  const { lines } = linesOf(rawScreen);
  return providerId === "claude" ? asksClaude(lines) : providerId === "codex" && asksCodex(lines);
}

/** The permission dialog that has the keys, or null: there is none, or it is not a known
 *  one. Give it the visible screen only, with its escape sequences. */
export function readPermission(rawScreen: string, providerId: string): PermissionDialog | null {
  const { lines, rawLines } = linesOf(rawScreen);
  if (providerId === "claude") return readClaude(lines);
  return providerId === "codex" ? readCodex(lines, rawLines) : null;
}

/** True when the dialog shows all of this request, of this agent, word for word. */
export function showsPermission(
  { shown, asker, allowKey }: PermissionDialog, permission: PromptPermission, { cwd, agentType }: Pick<PromptRecord, "cwd" | "agentType">,
): boolean {
  if ((asker !== null) !== (agentType !== undefined) || (asker?.type !== undefined && asker.type !== agentType)) return false;
  if (shown.kind === "command" && permission.kind === "command") {
    const { command, description } = permission;
    if (allowKey === "1") {
      return (shown.command.isBarred || !command.includes("\n")) && showsText(shown.command, command)
        && showsText(shown.description!, description ?? CLAUDE_NO_DESCRIPTION);
    }
    return showsText(shown.command, `$ ${command}`)
      && (shown.description ? description !== undefined && showsText(shown.description, `Reason: ${description}`) : description === undefined);
  }
  if (shown.kind === "command" || permission.kind === "command" || resolve(cwd, shown.path) !== permission.path) return false;
  if (shown.kind === "write") return permission.kind === "write" && shown.content === permission.content.replace(/\n$/, "");
  if (permission.kind !== "edit") return false;
  const { before, after } = shown;
  const at = before.indexOf(permission.before);
  return at !== -1 && at === before.lastIndexOf(permission.before)
    && before.slice(0, at) + permission.after + before.slice(at + permission.before.length) === after;
}

/** False when the dialog is surely not for this request. It ignores all spaces and where a
 *  text stands, so it is true for each request that the dialog can be for, also when a text
 *  has the words of a dialog in it. Two changes of one file can look the same, so there
 *  only the name counts. */
export function couldShow(dialog: PermissionDialog, permission: PromptPermission): boolean {
  const texts = permission.kind === "command" ? [permission.command, permission.description ?? ""] : [basename(permission.path)];
  return texts.every((text) => dialog.compact.includes(compact(text)));
}
