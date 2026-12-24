/** What a Claude session runs in the background: shells, monitors and subagents. Claude
 *  tells what starts to its hooks, and what ends to its log. The hooks keep a list
 *  (`background-store.ts`), and a task of it runs unless the log has its end.
 *
 *  -> See: `doc/main/cli/state-contract.md#background-work`. */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { runningToolsDir } from "./live.ts";
import type { SessionState } from "./model.ts";

export type BackgroundKind = "shell" | "monitor" | "agent";

export interface BackgroundTask {
  id: string;
  kind: BackgroundKind;
  /** The size of the log when the task was known to run. Null for an agent that ended: it
   *  can wake up. */
  since: number | null;
}

/** `createdAt` names the process of the agent: its tasks end with it. */
export interface BackgroundFile {
  createdAt: string;
  logId: string;
  tasks: BackgroundTask[];
}

/** How many of each kind run. A kind that has none is absent. */
export type BackgroundCount = Partial<Record<BackgroundKind, number>>;

export const BACKGROUND_FILE = "background.json";
export const backgroundPath = (handle: string): string => join(runningToolsDir(handle), BACKGROUND_FILE);

/** A hook runs a moment after its event, so the end of a short task can be in the log before
 *  `since`. An id is used once, so to look further back is safe. Only an agent ends more
 *  than once under one id. */
const SLACK_BYTES = 64 * 1024;
const readFrom = ({ kind, since }: BackgroundTask & { since: number }): number =>
  kind === "agent" ? since : Math.max(0, since - SLACK_BYTES);

/** One turn, as a rule: each `Stop` gives a new list. */
const MAX_BYTES = 4 * 1024 * 1024;

const ENQUEUED = Buffer.from('"type":"queue-operation"');
const NEWLINE = 0x0a;
const ENDED = /<status>(completed|failed|killed|stopped)<\/status>|<event>\[Monitor expired after /;

/** The task that the record in `line` ends. */
function endedTask(line: string): string | undefined {
  try {
    const { type, operation, content } = JSON.parse(line);
    if (type !== "queue-operation" || operation !== "enqueue" || typeof content !== "string") return undefined;
    if (!content.startsWith("<task-notification>") || !ENDED.test(content)) return undefined;
    return /<task-id>([^<]*)<\/task-id>/.exec(content)?.[1];
  } catch {
    return undefined; // The first line can be cut, and the last one is still being written.
  }
}

/** The last end of each task in `log`, which starts at the byte `from`. */
function endsIn(log: Buffer, from: number): Map<string, number> {
  const ends = new Map<string, number>();
  for (let at = log.indexOf(ENQUEUED); at !== -1; ) {
    const start = log.lastIndexOf(NEWLINE, at) + 1;
    const newline = log.indexOf(NEWLINE, at);
    const end = newline === -1 ? log.length : newline;
    const id = endedTask(log.toString("utf-8", start, end));
    if (id !== undefined) ends.set(id, from + start);
    at = log.indexOf(ENQUEUED, end);
  }
  return ends;
}

async function readFileOf(handle: string): Promise<BackgroundFile | null> {
  try {
    return JSON.parse(await readFile(backgroundPath(handle), "utf-8")) as BackgroundFile;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Null when it is not known: no hook has told it for this process and this log, or too much
 *  was logged since. `readLog` gives the bytes from an offset to `size`. */
export async function readBackground(
  { handle, createdAt }: SessionState,
  logId: string,
  size: number,
  readLog: (from: number) => Promise<Buffer>,
): Promise<BackgroundCount | null> {
  const file = await readFileOf(handle);
  if (file?.createdAt !== createdAt || file.logId !== logId) return null;
  const tasks = file.tasks.filter((task): task is BackgroundTask & { since: number } => task.since !== null);
  if (tasks.length === 0) return {};
  const from = Math.min(...tasks.map(readFrom));
  // A task that began after `size` was taken is of the next read.
  if (size - from > MAX_BYTES) return null;
  const ends = from < size ? endsIn(await readLog(from), from) : new Map<string, number>();
  const count: BackgroundCount = {};
  for (const task of tasks) {
    if ((ends.get(task.id) ?? -1) < readFrom(task)) count[task.kind] = (count[task.kind] ?? 0) + 1;
  }
  return count;
}
