/** The writer of the prompt records, and the event table that keeps them. Call it under
 *  the state lock of the session: a record and the status change together.
 *  -> See: `doc/main/cli/prompts.md`. */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { uniqueName } from "../unique-name.ts";
import type { HookEvent } from "./model.ts";
import {
  MAX_PROMPT_FILES, openPrompts, parseRecord, parseResults, promptDir, QUESTION_TOOLS, recordFiles, RESULTS_FILE,
  type OpenPrompts, type PromptRecord, type PromptResult,
} from "./prompts.ts";
import { hasAnswers } from "./providers/question-response.ts";

const MAX_INPUT_BYTES = 64 * 1024;
const MAX_CALL_CHARS = 4096;
/** A call asks within a second of its PreToolUse, or not at all. */
const CLOSED_MAX_AGE_MS = 60_000;
const KEPT_RESULTS = 20;

const MAIN = "_main";
const UNKNOWN = "_unknown";
const AGENT_ID = /^[A-Za-z0-9-]{1,64}$/;

/** The part of a hook payload that a record is made of. */
export interface PromptEvent {
  event: HookEvent;
  tool?: string;
  input?: unknown;
  /** Of a call that is done. */
  response?: unknown;
  toolUseId?: string;
  agentId?: string;
  agentType?: string;
  cwd?: string;
}

const agentKey = (agentId: string | undefined) =>
  !agentId ? MAIN : AGENT_ID.test(agentId) ? agentId : UNKNOWN;

/** `command` names a call: Codex adds a reason to the input when it asks. */
const callText = (tool: string, input: unknown): string =>
  JSON.stringify([tool, (input as { command?: unknown } | null | undefined)?.command ?? input]);

/** Only a long call needs the hash: its module takes longer to load than a hook to run. */
const callHash = (text: string): string =>
  process.getBuiltinModule("node:crypto").createHash("sha256").update(text).digest("hex");

const callOf = (text: string): string => (text.length > MAX_CALL_CHARS ? callHash(text) : text);
const isCall = (call: string | undefined, text: string): boolean =>
  call !== undefined && (call === text || call === callHash(text));

const keptInput = (input: unknown): Pick<PromptRecord, "input" | "terminalOnly"> =>
  (Buffer.byteLength(JSON.stringify(input) ?? "") > MAX_INPUT_BYTES ? { terminalOnly: true } : { input });

function newRecord(event: PromptEvent, session: string, open: boolean): PromptRecord {
  const { tool = "", input, toolUseId, agentId, agentType = "subagent", cwd = "" } = event;
  return {
    id: uniqueName(), session, at: new Date().toISOString(), tool, cwd, open,
    call: callOf(callText(tool, input)),
    ...keptInput(input),
    ...(toolUseId ? { toolUseId } : {}),
    ...(agentId ? { agentType } : {}),
  };
}

/** It is open, but not known which call it is: no hook of a call removes it. */
function marker(event: PromptEvent, session: string): PromptRecord {
  const { toolUseId: _, ...record } = newRecord(event, session, true);
  return { ...record, terminalOnly: true };
}

const isMarker = (record: PromptRecord) => record.terminalOnly === true && record.toolUseId === undefined;

/** An open record is never replaced by another call: then it is not known what the screen
 *  shows. */
function afterOtherCall(current: PromptRecord, event: PromptEvent, session: string): PromptRecord {
  if (!isMarker(current)) return marker(event, session);
  const { early: _, ...rest } = current;
  return current.early ? rest : current;
}

/** Claude does not wait for its hooks, so the two of one call can change places. Both have
 *  the same input. */
function pairEarly({ early, terminalOnly: _, ...rest }: PromptRecord, { tool, input, toolUseId }: PromptEvent): PromptRecord | null {
  const isSame = JSON.stringify([rest.tool, rest.input]) === JSON.stringify([tool, input]);
  return early && toolUseId && isSame ? { ...rest, toolUseId } : null;
}

/** The record of one agent after an event of that agent; null when it has none. */
export function nextRecord(current: PromptRecord | null, event: PromptEvent, session: string): PromptRecord | null {
  const isQuestion = QUESTION_TOOLS.has(event.tool ?? "");
  const isUnknownAgent = agentKey(event.agentId) === UNKNOWN;
  switch (event.event) {
    case "PreToolUse":
      if (current?.open) return pairEarly(current, event) ?? afterOtherCall(current, event, session);
      if (isUnknownAgent) return isQuestion ? marker(event, session) : null;
      return newRecord(event, session, isQuestion);
    case "PermissionRequest": {
      if (isQuestion) return current; // Its PreToolUse opened the record.
      if (current?.open) return afterOtherCall(current, event, session);
      if (!current || !isCall(current.call, callText(event.tool ?? "", event.input))) {
        return { ...marker(event, session), ...(isUnknownAgent ? {} : { early: true }) };
      }
      return { ...current, input: undefined, ...keptInput(event.input), open: true, cwd: event.cwd ?? current.cwd };
    }
    case "PostToolUse":
    case "PostToolUseFailure":
      if (current?.early) return afterOtherCall(current, event, session);
      return current?.toolUseId && current.toolUseId === event.toolUseId ? null : current;
    case "UserPromptSubmit":
    case "Stop":
    case "StopFailure":
      return event.agentId ? current : null;
    default:
      return current;
  }
}

function readRecordFiles(dir: string): string[] {
  return existsSync(dir) ? recordFiles(readdirSync(dir)) : [];
}

/** Null when the file is gone: a reader without the lock can lose it to a hook. */
function readIfPresent(path: string): string | null {
  try {
    return readFileSync(path, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function writeAtomically(dir: string, file: string, value: unknown): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `${file}.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 }); // A command can hold a secret.
  renameSync(tmp, join(dir, file));
}

export function readOpenPromptsSync(handle: string, session: string): OpenPrompts {
  const dir = promptDir(handle);
  const files = readRecordFiles(dir);
  const contents = files.map((file) => readIfPresent(join(dir, file))).filter((raw) => raw !== null);
  const { open, complete } = openPrompts(contents, session);
  return { open, complete: complete && files.length <= MAX_PROMPT_FILES };
}

/** Apply a hook event that the session accepted. */
export function applyPromptEvent(handle: string, session: string, event: PromptEvent): void {
  const dir = promptDir(handle);
  if (event.event === "SessionStart") return clearRecords(handle);
  if (event.event === "UserPromptSubmit") dropOldClosedRecords(dir);
  const file = `${agentKey(event.agentId)}.json`;
  const path = join(dir, file);
  const raw = readIfPresent(path);
  const held = raw === null ? null : parseRecord(raw) ?? marker(event, session);
  const current = held?.session === session ? held : null;
  const next = nextRecord(current, event, session);
  if (next === current) return;
  if (next) return writeAtomically(dir, file, next);
  rmSync(path, { force: true });
  if (current) settleResult(handle, session, current.id, event);
}

/** The prompt is closed. Somebody can have answered it in the terminal, so its result is
 *  confirmed only when the provider reports the same answers. A call that ran was allowed. */
function settleResult(handle: string, session: string, id: string, { event, input, response }: PromptEvent): void {
  const held = readResultsSync(handle).find((result) => result.id === id);
  if (!held) return;
  const isDone = event === "PostToolUse" || event === "PostToolUseFailure";
  const isProven = "answers" in held ? hasAnswers(input, response, held.answers) : isDone && held.decision === "allow";
  saveResult(handle, session, id, isProven ? { ...held, state: "confirmed" } : held);
}

/** The call that the main agent made last, while it is not known to be done. */
export function readMainRecordId(handle: string, session: string): string | null {
  const raw = readIfPresent(join(promptDir(handle), `${MAIN}.json`));
  const record = raw === null ? null : parseRecord(raw);
  return record?.session === session ? record.id : null;
}

/** A subagent that ends with a call that a rule denied leaves its closed record. */
function dropOldClosedRecords(dir: string): void {
  for (const file of readRecordFiles(dir)) {
    const path = join(dir, file);
    const record = parseRecord(readFileSync(path, "utf-8"));
    if (record && !record.open && Date.now() - Date.parse(record.at) > CLOSED_MAX_AGE_MS) rmSync(path, { force: true });
  }
}

/** Delete these prompts, and the files that are no records. A closed record stays: its call
 *  can ask next. */
export function deleteOpenRecords(handle: string, open: PromptRecord[]): void {
  const ids = new Set(open.map((record) => record.id));
  const dir = promptDir(handle);
  for (const file of readRecordFiles(dir)) {
    const path = join(dir, file);
    const record = parseRecord(readFileSync(path, "utf-8"));
    if (!record || ids.has(record.id)) rmSync(path, { force: true });
  }
}

/** Delete the records, but not the results: a retry can come later. */
export function clearRecords(handle: string): void {
  const dir = promptDir(handle);
  for (const file of readRecordFiles(dir)) rmSync(join(dir, file), { force: true });
}

export function deletePrompts(handle: string): void {
  rmSync(promptDir(handle), { recursive: true, force: true });
}

export function movePrompts(oldHandle: string, newHandle: string): void {
  deletePrompts(newHandle);
  if (existsSync(promptDir(oldHandle))) renameSync(promptDir(oldHandle), promptDir(newHandle));
}

export function readResultsSync(handle: string): PromptResult[] {
  const raw = readIfPresent(join(promptDir(handle), RESULTS_FILE));
  return raw === null ? [] : parseResults(raw);
}

/** Set the result of one prompt, or remove it. The results of open prompts are all kept. */
export function saveResult(handle: string, session: string, id: string, result: PromptResult | null): void {
  const openIds = new Set(readOpenPromptsSync(handle, session).open.map((record) => record.id));
  const all = [...readResultsSync(handle).filter((held) => held.id !== id), ...(result ? [result] : [])];
  const oldest = all.filter((held) => !openIds.has(held.id)).slice(0, -KEPT_RESULTS);
  writeAtomically(promptDir(handle), RESULTS_FILE, all.filter((held) => !oldest.includes(held)));
}
