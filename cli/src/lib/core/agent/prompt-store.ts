/** The writer of the prompt records, and the event table that keeps them. Call it under
 *  the state lock of the session: a record and the status change together.
 *  -> See: `doc/main/cli/prompts.md`. */

import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HookEvent } from "./model.ts";
import {
  MAX_PROMPT_FILES, openPrompts, parseRecord, parseResults, promptDir, QUESTION_TOOLS, recordFiles, RESULTS_FILE,
  type OpenPrompts, type PromptRecord, type PromptResult,
} from "./prompts.ts";

const MAX_INPUT_CHARS = 64 * 1024;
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
  toolUseId?: string;
  agentId?: string;
  agentType?: string;
  cwd?: string;
}

const agentKey = (agentId: string | undefined) =>
  !agentId ? MAIN : AGENT_ID.test(agentId) ? agentId : UNKNOWN;

/** `command` and `file_path` name a call: Codex adds a reason to the input when it asks. */
function callHash(tool: string, input: unknown): string {
  const { command, file_path } = (input ?? {}) as Record<string, unknown>;
  return createHash("sha256").update(JSON.stringify([tool, command ?? file_path ?? input])).digest("hex");
}

const isTooLarge = (input: unknown) => (JSON.stringify(input) ?? "").length > MAX_INPUT_CHARS;

function newRecord(event: PromptEvent, session: string, open: boolean): PromptRecord {
  const { tool = "", input, toolUseId, agentType, cwd = "" } = event;
  return {
    id: randomUUID(), session, at: new Date().toISOString(), tool, cwd, open,
    call: callHash(tool, input),
    ...(isTooLarge(input) ? { terminalOnly: true as const } : { input }),
    ...(toolUseId ? { toolUseId } : {}),
    ...(agentType ? { agentType } : {}),
  };
}

/** It is open, but not known which call it is: no hook of a call removes it. */
function marker(event: PromptEvent, session: string): PromptRecord {
  const { toolUseId: _, ...record } = newRecord(event, session, true);
  return { ...record, terminalOnly: true };
}

const isMarker = (record: PromptRecord) => record.terminalOnly === true && record.toolUseId === undefined;

/** The record of one agent after an event of that agent; null when it has none. An open
 *  record is never replaced by another call: then it is not known what the screen shows. */
export function nextRecord(current: PromptRecord | null, event: PromptEvent, session: string): PromptRecord | null {
  const isQuestion = QUESTION_TOOLS.has(event.tool ?? "");
  const isUnknownAgent = agentKey(event.agentId) === UNKNOWN;
  switch (event.event) {
    case "PreToolUse":
      if (current?.open) return isMarker(current) ? current : marker(event, session);
      if (isUnknownAgent) return isQuestion ? marker(event, session) : null;
      return newRecord(event, session, isQuestion);
    case "PermissionRequest": {
      if (isQuestion) return current; // Its PreToolUse opened the record.
      if (current?.open) return isMarker(current) ? current : marker(event, session);
      if (current?.call !== callHash(event.tool ?? "", event.input)) return marker(event, session);
      return { ...current, open: true, cwd: event.cwd ?? current.cwd, ...(current.terminalOnly ? {} : { input: event.input }) };
    }
    case "PostToolUse":
    case "PostToolUseFailure":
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

function writeAtomically(dir: string, file: string, value: unknown): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `${file}.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 }); // A command can hold a secret.
  renameSync(tmp, join(dir, file));
}

export function readOpenPromptsSync(handle: string, session: string): OpenPrompts {
  const dir = promptDir(handle);
  try {
    const files = readRecordFiles(dir);
    if (files.length > MAX_PROMPT_FILES) return { open: [], complete: false };
    return openPrompts(files.map((file) => readFileSync(join(dir, file), "utf-8")), session);
  } catch {
    return { open: [], complete: false };
  }
}

/** Apply a hook event that the session accepted. */
export function applyPromptEvent(handle: string, session: string, event: PromptEvent): void {
  const dir = promptDir(handle);
  if (event.event === "SessionStart") return clearRecords(handle);
  if (event.event === "UserPromptSubmit") dropOldClosedRecords(dir);
  const file = `${agentKey(event.agentId)}.json`;
  const path = join(dir, file);
  const held = existsSync(path) ? parseRecord(readFileSync(path, "utf-8")) ?? marker(event, session) : null;
  const current = held?.session === session ? held : null;
  const next = nextRecord(current, event, session);
  if (next === current) return;
  if (next) writeAtomically(dir, file, next);
  else rmSync(path, { force: true });
}

/** A subagent that ends with a call that a rule denied leaves its closed record. */
function dropOldClosedRecords(dir: string): void {
  for (const file of readRecordFiles(dir)) {
    const path = join(dir, file);
    const record = parseRecord(readFileSync(path, "utf-8"));
    if (record && !record.open && Date.now() - Date.parse(record.at) > CLOSED_MAX_AGE_MS) rmSync(path, { force: true });
  }
}

export function deleteRecord(handle: string, id: string): void {
  const dir = promptDir(handle);
  for (const file of readRecordFiles(dir)) {
    const path = join(dir, file);
    if (parseRecord(readFileSync(path, "utf-8"))?.id === id) rmSync(path, { force: true });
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
  const path = join(promptDir(handle), RESULTS_FILE);
  return existsSync(path) ? parseResults(readFileSync(path, "utf-8")) : [];
}

/** Set the result of one prompt, or remove it. The results of open prompts are all kept. */
export function saveResult(handle: string, session: string, id: string, result: PromptResult | null): void {
  const openIds = new Set(readOpenPromptsSync(handle, session).open.map((record) => record.id));
  const others = readResultsSync(handle).filter((held) => held.id !== id);
  const oldest = others.filter((held) => !openIds.has(held.id)).slice(0, -KEPT_RESULTS);
  const kept = others.filter((held) => !oldest.includes(held));
  writeAtomically(promptDir(handle), RESULTS_FILE, result ? [...kept, result] : kept);
}
