/** Strict: a key here lets a command run. All that is not known, not complete or not equal gives
 * no match, and then the user answers in Terminal. No I/O: the server also reads a capture
 * through it. -> See: `doc/main/cli/prompts.md#permissions` */

import { basename, resolve } from "node:path";
import { stripAnsi } from "../model.ts";
import { CODEX_PLAN, type PromptPermission, type PromptRecord } from "../prompts.ts";
import { readPlan, showsPlan, type PlanDialog } from "./plan.ts";
import { planMenuOpen } from "./plan-menu.ts";
import { patchFiles, patchOf } from "../tool-input.ts";
import { CLAUDE_FRAME, CLAUDE_HIDDEN_PART, CLAUDE_ROW, CLAUDE_RULE, displayWidth, isBlank, items, showsText, trimBlank, withoutSidePane, WRAP_SLACK, type Wrapped } from "./screen-text.ts";

interface ShownText extends Wrapped {
  isBarred?: boolean;
}

type ShownCall =
  | { kind: "command"; command: ShownText; description: ShownText | null }
  | { kind: "write"; path: string; content: string }
  | { kind: "edit"; path: string; before: string; after: string };

type Shown = ShownCall | { kind: "patch"; files: Wrapped[]; subject: string; counts: string } | ({ kind: "plan" } & PlanDialog) | { kind: "planMenu" };

export interface PermissionDialog {
  shown: Shown;
  asker: { type?: string } | null;
  warning?: string;
  compact: string;
  /** Yes, once, with any current row. Enter would take the current row. */
  allowKey: `${number}` | "y";
}

/** All but the line break that does not show, or that looks like a plain space, and a space at
 * the end of a line. */
const HIDDEN = /(?!\n)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|(?! )\p{Zs}| (?=\n|$)/u;

/** The dialog does not show the lines of a patch, so a tab or a space at an end is no danger there. */
const HIDDEN_IN_PATCH = /(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|(?! )\p{Zs}/u;

/** The fields of each tool that Chat knows. Another one could change what the call does. */
const COMMAND_FIELDS = ["command", "description", "timeout", "run_in_background", "sandbox_permissions"];
const WRITE_FIELDS = ["file_path", "content"];
const PLAN_FIELDS = ["plan", "planFilePath"];
const EDIT_FIELDS = ["file_path", "old_string", "new_string", "replace_all"];

export function permissionOf(tool: string, input: unknown): PromptPermission | null {
  const fields = (input ?? {}) as Record<string, unknown>;
  const has = (known: string[], texts: string[]) =>
    Object.keys(fields).every((field) => known.includes(field))
    && texts.every((field) => typeof fields[field] === "string" && !HIDDEN.test(fields[field]));
  const { timeout, run_in_background: background } = fields;
  const { command, description, sandbox_permissions: sandbox, file_path: path, content, old_string: before, new_string: after } = fields as Record<string, string>;
  if (tool === "Bash" && has(COMMAND_FIELDS, ["command", ...(description === undefined ? [] : ["description"])])) {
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
  if (tool === "apply_patch" && Object.keys(fields).join() === "command") {
    const patch = patchOf(fields); // How the dialog shows a file that moves or goes away was never seen.
    const files = patchFiles(patch ?? "");
    return patch && files.length > 0 && !HIDDEN_IN_PATCH.test(patch) && !/^\*\*\* (Move to|Delete File): /m.test(patch) ? { kind: "patch", patch, files } : null;
  }
  if (tool === CODEX_PLAN && typeof fields["plan"] === "string") return { kind: "plan", plan: fields["plan"] };
  // A letter that does not show is no danger here: each step of the plan asks for itself.
  if (tool === "ExitPlanMode" && Object.keys(fields).every((field) => PLAN_FIELDS.includes(field)) && PLAN_FIELDS.every((field) => typeof fields[field] === "string")) {
    return { kind: "plan", plan: fields["plan"] as string, path: fields["planFilePath"] as string };
  }
  return null;
}

function blocksOf(lines: string[]): string[][] {
  const blocks: string[][] = [[]];
  for (const line of lines) {
    if (isBlank(line)) blocks.push([]);
    else blocks.at(-1)!.push(line);
  }
  return blocks.filter((block) => block.length > 0);
}

const compact = (text: string) => text.replace(/[\s│]/g, "");

const joined = (lines: string[]) => lines.map((line) => line.trim()).join(" ");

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

/** The first row allows once, the last one denies, and those between allow more. Codex names a
 * key for each: no other row can have the key of the first or the last. */
const isKnown = (rows: string[] | null, yes: string, no: string) =>
  rows !== null && rows.length >= 2 && rows[0] === yes && rows.at(-1) === no
  && rows.slice(1, -1).every((row) => row.startsWith("Yes, and ") && !/\((y|esc)\)/.test(row));

const CLAUDE_TITLE = /^(Bash command|Create file|Edit file)(?: · from the (.+) agent)?$/;
const CLAUDE_HINTS = [
  "tab to amend", "ctrl+x r to report unwanted prompt", "ctrl+x ctrl+k twice to stop background agents", "esc to cancel",
];
const CLAUDE_NO_DESCRIPTION = "Run shell command";

const isClaudeHint = (hint: string) =>
  CLAUDE_HINTS.includes(hint) || (hint.endsWith("…") && CLAUDE_HINTS.some((known) => known.startsWith(hint.slice(0, -1))));

const isTitleNote = (note: string) => /^\d+ of \d+$/.test(note) || isClaudeHint(note);

function isClaudeFooter(lines: string[]): boolean {
  const hints = joined(lines).split(" · ");
  return lines.every((line) => /^ \S/.test(line)) && hints.every(isClaudeHint) && hints.includes("esc to cancel");
}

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

/** Beside a pane, a row with a bar of its own also hides the start, and the rows above it are not compared. */
function readClaudePlan(lines: string[], needsStart: boolean): PermissionDialog | null {
  const plan = readPlan(lines);
  return plan && (plan.hasStart || !needsStart) ? { shown: { kind: "plan", ...plan }, asker: null, compact: compact(plan.rows.join("\n")), allowKey: plan.approveKey } : null;
}

interface ClaudeTitle {
  name: string;
  agent?: string;
  below: string[];
}

function readClaudeTitle(lines: string[]): ClaudeTitle | null {
  const [first = "", ...rest] = lines;
  const more = rest.findIndex((line) => !/^ {5,}\S/.test(line));
  const [left, ...notes] = first.trim().split(/ {2,}/);
  const match = CLAUDE_TITLE.exec(joined([left!, ...rest.slice(0, Math.max(more, 0))]));
  if (!match || more === -1 || notes.length > 1 || !(notes[0]?.split(" · ") ?? []).every(isTitleNote)) return null;
  return { name: match[1]!, ...(match[2] ? { agent: match[2] } : {}), below: rest.slice(more) };
}

function claudeText(lines: string[], width: number): ShownText | null {
  const isBarred = lines[0]?.startsWith(" │") ?? false;
  const indent = isBarred ? 3 : 1;
  if (lines.length === 0 || !lines.every((line) => (isBarred ? /^ │( |$)/ : /^ /).test(line))) return null;
  return { rows: lines.map((line) => line.slice(indent)), limit: width - indent - WRAP_SLACK, isBarred };
}

function readClaudeShown({ name, below }: ClaudeTitle, content: string[], width: number): ShownCall | null {
  if (name === "Bash command") {
    const [command, description] = [claudeText(content, width), claudeText(below, width)];
    return command && description && { kind: "command", command, description };
  }
  if (below.length !== 1 || !/^ \S/.test(below[0]!)) return null;
  const path = below[0]!.slice(1);
  if (name === "Create file") {
    const lines = readFileLines(content, 0, width - 1);
    return lines && { kind: "write", path, content: lines.map(({ text }) => text).join("") };
  }
  const lines = readFileLines(content, 1, width);
  if (!lines) return null;
  const side = (other: string) => lines.filter(({ sign }) => sign !== other).map(({ text }) => text).join("");
  return { kind: "edit", path, before: side("+"), after: side("-") };
}

interface FileLine {
  sign: string;
  text: string;
}

/** Each line has a number; a row without one goes on with the line above, which was cut where the
 * pane ends. The text of a line has its line break, but for the last one of a file that has none. */
function readFileLines(rows: string[], signs: 0 | 1, width: number): FileLine[] | null {
  const numberEnd = /^ +\d+/.exec(rows[0] ?? "")?.[0].length ?? 0;
  const lines: FileLine[] = [];
  for (const [i, row] of rows.entries()) {
    const [number, gap, sign, text] = [row.slice(0, numberEnd), row[numberEnd] ?? " ", row.slice(numberEnd + 1).slice(0, signs), row.slice(numberEnd + 1 + signs)];
    if (gap !== " " || (signs === 1 && !["", " ", "+", "-", "\\"].includes(sign))) return null;
    if (/^ +\d+$/.test(number) && sign !== "\\") {
      lines.push({ sign, text: `${text}\n` });
      continue;
    }
    const line = lines.at(-1);
    if (!line || number.trim() !== "") return null;
    if (sign === "\\" && text === " No newline at end of file") {
      line.text = line.text.slice(0, -1);
      continue;
    }
    const cut = cutSpace(rows[i - 1]!, text, width);
    if (sign !== line.sign || cut === null || !line.text.endsWith("\n")) return null;
    line.text = `${line.text.slice(0, -1)}${cut}${text}\n`;
  }
  return lines;
}

/** What the screen dropped at the end of a full row: one space, or nothing when a wide character
 * did not fit there. */
function cutSpace(row: string, next: string, width: number): string | null {
  const free = width - displayWidth(row);
  if (next === "" || (free !== 0 && free !== 1)) return null;
  return free === 1 && displayWidth([...next][0]!) === 1 ? " " : "";
}

function claudeQuestion(shown: ShownCall): string {
  if (shown.kind === "command") return "Do you want to proceed?";
  const name = basename(shown.path);
  return shown.kind === "write" ? `Do you want to create ${name}?` : `Do you want to make this edit to ${name}?`;
}

const CODEX_TITLE = "Would you like to run the following command?";
const CODEX_TITLE_START = "  Would you like to run the following";
const CODEX_ROW = /^([› ]) (\d)\. (.*)$/;
const CODEX_FOOTER = "Press enter to confirm or esc to cancel";
const CODEX_THREAD_FOOTER = `${CODEX_FOOTER} or o to open thread`;
const CODEX_HIDDEN_PART = /^\[… \d+ lines\]/;

function readCodexEnd(lines: string[]): { rowsStart: number; footer: string } | null {
  const rowsStart = lines.findLastIndex((line) => CODEX_ROW.exec(line)?.[2] === "1");
  const below = lines.slice(Math.max(rowsStart, 0));
  const footerStart = below.findIndex((line) => /^ {2}Press /.test(line));
  const rows = readRows(trimBlank(below.slice(0, Math.max(footerStart, 0))), CODEX_ROW, 5);
  if (rowsStart === -1 || !isKnown(rows, "Yes, proceed (y)", "No, and tell Codex what to do differently (esc)")) return null;
  return { rowsStart, footer: joined(below.slice(footerStart)) };
}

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

const CODEX_PATCH_TITLE = "Would you like to make the following edits?";
const CODEX_PATCH_TITLE_START = "  Would you like to make the";
const CODEX_PATCH_TEXT = "Description: Apply proposed file edits";
const CODEX_PATCH_FILE = /^ {2}Destination:( |$)/;

const CODEX_SUMMARY = /^• (?:Edited|Added) (.+) \((\+\d+ -\d+)\)$/;

/** It names the files, not their lines. The text above it says how many lines change. */
function readCodexPatch(lines: string[], rawLines: string[]): PermissionDialog | null {
  const end = readCodexEnd(lines);
  const start = lines.findIndex((line) => line.startsWith(CODEX_PATCH_TITLE_START));
  if (!end || start === -1 || lines.some((line, i) => i > start && line.startsWith(CODEX_PATCH_TITLE_START))) return null;
  const block = lines.slice(start, end.rowsStart);
  const [title, body = [], ...others] = blocksOf(block);
  const firstFile = body.findIndex((line) => CODEX_PATCH_FILE.test(line));
  const files = firstFile === -1 ? null : items(body.slice(firstFile), CODEX_PATCH_FILE);
  if (joined(title!) !== CODEX_PATCH_TITLE || joined(body.slice(0, Math.max(firstFile, 0))) !== CODEX_PATCH_TEXT) return null;
  if (!files || others.length > 0 || end.footer !== CODEX_FOOTER || !body.every((line) => /^ {2}\S/.test(line))) return null;
  const summary = CODEX_SUMMARY.exec(lines.slice(0, start).findLast((line) => line.startsWith("• ")) ?? "");
  if (!summary) return null;
  const [, subject, counts] = summary as unknown as [string, string, string];
  const limit = Math.max(...rawLines.map((raw) => displayWidth(stripAnsi(raw)))) - 2 - WRAP_SLACK;
  return {
    compact: compact(block.join("\n")), asker: null, allowKey: "y",
    shown: { kind: "patch", subject, counts, files: files.map((rows) => ({ rows: rows.map((line) => line.slice(2)), limit })) },
  };
}

function linesOf(rawScreen: string, providerId: string): { lines: string[]; rawLines: string[]; isCut: boolean } {
  const screen = rawScreen.trimEnd().split("\n");
  const rawLines = providerId === "claude" ? withoutSidePane(screen) : screen;
  return { rawLines, lines: rawLines.map((line) => stripAnsi(line).trimEnd()), isCut: rawLines !== screen };
}

export function asksPermission(rawScreen: string, providerId: string): boolean {
  const { lines } = linesOf(rawScreen, providerId);
  return providerId === "claude" ? asksClaude(lines) : providerId === "codex" && asksCodex(lines);
}

export function readPermission(rawScreen: string, providerId: string): PermissionDialog | null {
  const { lines, rawLines, isCut } = linesOf(rawScreen, providerId);
  if (providerId === "claude") return readClaude(lines) ?? readClaudePlan(lines, isCut);
  if (providerId !== "codex") return null;
  return planMenuOpen(lines) ? { shown: { kind: "planMenu" }, asker: null, compact: "", allowKey: "1" } : readCodex(lines, rawLines) ?? readCodexPatch(lines, rawLines);
}

export function showsPermission(
  { shown, asker, allowKey }: PermissionDialog, permission: PromptPermission, { cwd, agentType }: Pick<PromptRecord, "cwd" | "agentType">,
): boolean {
  if ((asker !== null) !== (agentType !== undefined) || (asker?.type !== undefined && asker.type !== agentType)) return false;
  if (shown.kind === "planMenu") return permission.kind === "plan" && permission.path === undefined;
  if (shown.kind === "plan" || permission.kind === "plan") return shown.kind === "plan" && permission.kind === "plan" && showsPlan(shown, permission);
  if (shown.kind === "patch" || permission.kind === "patch") {
    if (shown.kind !== "patch" || permission.kind !== "patch") return false;
    const files = permission.files.map((file) => resolve(cwd, file));
    const isNamed = files.length === 1 ? resolve(cwd, shown.subject) === files[0] : shown.subject === `${files.length} files`;
    return isNamed && shown.counts === countsOf(permission.patch) && showsFiles(shown.files, files);
  }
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
  if (shown.kind === "write") return permission.kind === "write" && shown.content === `${permission.content.replace(/\n$/, "")}\n`;
  if (permission.kind !== "edit") return false;
  const { before, after } = shown;
  const at = before.indexOf(permission.before);
  return at !== -1 && at === before.lastIndexOf(permission.before)
    && before.slice(0, at) + permission.after + before.slice(at + permission.before.length) === after;
}

const countsOf = (patch: string): string =>
  `+${patch.match(/^\+/gm)?.length ?? 0} -${patch.match(/^-/gm)?.length ?? 0}`;

/** In any order: each file has one row of its own, and each row one file. */
function showsFiles(shown: Wrapped[], files: string[]): boolean {
  const rowsOf = files.map((file) => shown.flatMap((rows, i) => (showsText(rows, `Destination: ${file}`) ? [i] : [])));
  return shown.length === files.length && rowsOf.every((rows) => rows.length === 1) && new Set(rowsOf.flat()).size === files.length;
}

/** False only when the dialog is surely not for this request: spaces and the place of a text do
 * not count, and a text can have the words of a dialog in it. Two changes of one file can look
 * the same, so there only the name counts. */
export function couldShow(dialog: PermissionDialog, permission: PromptPermission): boolean {
  const texts = permission.kind === "command" ? [permission.command, permission.description ?? ""]
    : permission.kind === "patch" ? permission.files.map((file) => basename(file))
    : [basename(permission.path ?? "")];
  return texts.every((text) => dialog.compact.includes(compact(text)));
}
