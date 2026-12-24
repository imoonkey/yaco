/** What an agent does right now: the turn that is open and the tools that run in it. It is
 *  a read of its own, apart from the state file and the log, so it cannot change a status,
 *  start a notification or stay in a transcript.
 *
 *  Exported: the app server reads it in process. The writer is `live-store.ts`.
 *  -> See: `doc/main/cli/state-contract.md#running-tools`. */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { runningDir } from "../paths/yaco-home.ts";
import { readLiveText, type LiveText } from "./live-text.ts";
import type { SessionState } from "./model.ts";

/** A call that has begun and not ended. */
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
  /** Absent when no hook tells it. */
  text?: LiveText;
}

/** Beside the session states, also when an override moves those. */
export function runningToolsRoot(): string {
  const override = process.env["YACO_AGENT_SESSIONS_DIR"];
  return override ? join(override, "running") : runningDir();
}

/** The folder of a session. It stays over its turns, so one watch covers them all. */
export const runningToolsDir = (handle: string): string => join(runningToolsRoot(), handle);

/** `<turn>.<call>.json`: neither id has a dot. */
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

/** The open turn of a session, or null when it has none. */
export async function readLiveTurn(state: SessionState): Promise<LiveTurn | null> {
  const { handle, status, turn } = state;
  if (!turn || (status !== "processing" && status !== "blocked")) return null;
  const [tools, text] = await Promise.all([readTools(handle, turn.id), readLiveText(state, turn.id)]);
  return { turn: turn.id, startedAt: turn.startedAt, tools, ...(text && { text }) };
}
