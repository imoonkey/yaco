/** -> See: `doc/main/cli/state-contract.md#running-tools` */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { ifPresent } from "../if-present.ts";
import { runningDir } from "../paths/yaco-home.ts";
import type { SessionState } from "./model.ts";

export interface RunningTool {
  id: string;
  tool: string;
  detail: string;
  startedAt: string;
}

export interface LiveTurn {
  turn: string;
  startedAt: string;
  tools: RunningTool[];
}

export function runningToolsRoot(): string {
  const override = process.env["YACO_AGENT_SESSIONS_DIR"];
  return override ? join(override, "running") : runningDir();
}

export const runningToolsDir = (handle: string): string => join(runningToolsRoot(), handle);

export const toolFile = (turn: string, id: string): string => `${turn}.${id}.json`;
export const isOfTurn = (file: string, turn: string): boolean => file.startsWith(`${turn}.`);

async function readTool(path: string): Promise<RunningTool | null> {
  const raw = await ifPresent(readFile(path, "utf-8")); // Null when the call ended.
  return raw === null ? null : JSON.parse(raw) as RunningTool;
}

async function readTools(handle: string, turn: string): Promise<RunningTool[]> {
  const dir = runningToolsDir(handle);
  const files = await ifPresent(readdir(dir)) ?? [];
  const own = files.filter((file) => isOfTurn(file, turn) && file.endsWith(".json"));
  const tools = await Promise.all(own.map((file) => readTool(join(dir, file))));
  return tools.filter((tool) => tool !== null).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

export async function readLiveTurn({ handle, status, turn }: SessionState): Promise<LiveTurn | null> {
  if (!turn || (status !== "processing" && status !== "blocked")) return null;
  return { turn: turn.id, startedAt: turn.startedAt, tools: await readTools(handle, turn.id) };
}
