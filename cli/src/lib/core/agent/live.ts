/** A read of its own, so it cannot change a status or start a notification. -> See:
 * `doc/main/cli/state-contract.md#running-tools` */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { runningDir } from "../paths/yaco-home.ts";
import type { SessionState } from "./model.ts";

export interface RunningTool {
  /** The id of the call in the log of the provider. */
  id: string;
  tool: string;
  /** The command, file, pattern or query in one line; empty when the call has none. */
  detail: string;
  startedAt: string;
}

export interface LiveTurn {
  turn: string;
  startedAt: string;
  /** Oldest first. */
  tools: RunningTool[];
}

/** Beside the session states, also when an override moves those. */
export function runningToolsRoot(): string {
  const override = process.env["YACO_AGENT_SESSIONS_DIR"];
  return override ? join(override, "running") : runningDir();
}

/** It stays over the turns, so one watch covers them all. */
export const runningToolsDir = (handle: string): string => join(runningToolsRoot(), handle);

/** Neither id has a dot. */
export const toolFile = (turn: string, id: string): string => `${turn}.${id}.json`;
export const isOfTurn = (file: string, turn: string): boolean => file.startsWith(`${turn}.`);

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

async function readTool(path: string): Promise<RunningTool | null> {
  try {
    return JSON.parse(await readFile(path, "utf-8")) as RunningTool;
  } catch (error) {
    if (isMissing(error)) return null; // The call ended.
    throw error;
  }
}

async function readTools(handle: string, turn: string): Promise<RunningTool[]> {
  const dir = runningToolsDir(handle);
  const files = await readdir(dir).catch((error: unknown) => {
    if (isMissing(error)) return [];
    throw error;
  });
  const own = files.filter((file) => isOfTurn(file, turn) && file.endsWith(".json"));
  const tools = await Promise.all(own.map((file) => readTool(join(dir, file))));
  return tools.filter((tool) => tool !== null).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

/** Null when no turn is open. */
export async function readLiveTurn({ handle, status, turn }: SessionState): Promise<LiveTurn | null> {
  if (!turn || (status !== "processing" && status !== "blocked")) return null;
  return { turn: turn.id, startedAt: turn.startedAt, tools: await readTools(handle, turn.id) };
}
