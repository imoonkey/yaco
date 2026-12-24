/** The writer of the running tools: one small file for each call. Call it under the state
 *  lock of the session: the open turn and its tools change together. The reader is
 *  `live.ts`. */

import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_FILE } from "./background.ts";
import { isOfTurn, runningToolsDir, toolFile, type RunningTool } from "./live.ts";
import { clampNotice, type HookEvent } from "./model.ts";
import { toolSubject } from "./tool-input.ts";

/** With a turn id of the same length the file name stays below the 255 bytes of a disk. */
const CALL_ID = /^[A-Za-z0-9_-]{1,100}$/;
/** A line of a phone or a desktop shows no more. */
const DETAIL_MAX = 300;

/** The part of a hook payload that a running tool is made of. */
export interface ToolEvent {
  tool_name?: string;
  tool_input?: unknown;
  tool_use_id?: string;
}

/** Keep the files of `turn` in step with its hooks. An event that is late is harmless: it
 *  only touches files of its own turn, and a reader looks at the open one. */
export function applyToolEvent(handle: string, event: HookEvent, turn: string, input: ToolEvent): void {
  const dir = runningToolsDir(handle);
  switch (event) {
    case "UserPromptSubmit":
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      return removeFiles(dir, (file) => !isOfTurn(file, turn) && file !== BACKGROUND_FILE);
    case "PreToolUse":
      return addTool(dir, turn, input);
    case "PostToolUse":
    case "PostToolUseFailure":
      if (isCallId(input.tool_use_id)) rmSync(join(dir, toolFile(turn, input.tool_use_id)), { force: true });
      return;
    case "Stop":
    case "StopFailure":
      return removeFiles(dir, (file) => isOfTurn(file, turn));
  }
}

const isCallId = (id: unknown): id is string => typeof id === "string" && CALL_ID.test(id);

function addTool(dir: string, turn: string, { tool_use_id: id, tool_name: tool, tool_input: input }: ToolEvent): void {
  if (!isCallId(id) || typeof tool !== "string") return;
  const running: RunningTool = { id, tool, detail: clampNotice(toolSubject(input), DETAIL_MAX), startedAt: new Date().toISOString() };
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, toolFile(turn, id));
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(running), { mode: 0o600 }); // A command can hold a secret.
  renameSync(tmp, path);
}

function removeFiles(dir: string, matches: (file: string) => boolean): void {
  if (!existsSync(dir)) return;
  for (const file of readdirSync(dir)) if (matches(file)) rmSync(join(dir, file), { force: true });
}

export function deleteRunningTools(handle: string): void {
  rmSync(runningToolsDir(handle), { recursive: true, force: true });
}

export function moveRunningTools(oldHandle: string, newHandle: string): void {
  deleteRunningTools(newHandle);
  if (existsSync(runningToolsDir(oldHandle))) renameSync(runningToolsDir(oldHandle), runningToolsDir(newHandle));
}
