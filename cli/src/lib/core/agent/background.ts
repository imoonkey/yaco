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
  /** When the task was known to run. Null for an agent that ended: it can wake up. */
  since: LogMoment | null;
}

type RunningTask = BackgroundTask & { since: LogMoment };

export interface LogMoment {
  /** The size of the log. */
  size: number;
  /** In ms. */
  time: number;
}

/** `createdAt` names the process of the agent: its tasks end with it. */
export interface BackgroundFile {
  createdAt: string;
  logId: string;
  /** False after a `/clear`: the tasks from before it run on, and the next `Stop` names them. */
  isComplete: boolean;
  tasks: BackgroundTask[];
}

/** How many of each kind run. A kind that has none is absent. */
export type BackgroundCount = Partial<Record<BackgroundKind, number>>;

export const BACKGROUND_FILE = "background.json";
export const backgroundPath = (handle: string): string => join(runningToolsDir(handle), BACKGROUND_FILE);

/** A hook runs a moment after its event, so an end can be in the log before `since.size`,
 *  and large records after it. */
const SLACK_BYTES = 2 * 1024 * 1024;

/** An id is used once, so any end of it is the end. Only an agent runs and ends more than
 *  once under one id: an end from before it was known to run is not its last. */
const endsTask = ({ kind, since }: RunningTask, endedAt: number): boolean => kind !== "agent" || endedAt >= since.time;

/** The slack and one turn, as a rule: each `Stop` gives a new list. */
const MAX_BYTES = 6 * 1024 * 1024;

const ENQUEUED = Buffer.from('"type":"queue-operation"');
const NEWLINE = 0x0a;
const ENDED = /<status>(completed|failed|killed|stopped)<\/status>/;
const EXPIRED = /<event>\[Monitor expired after (?:\d+[dhms] )+with (?:no|\d+) events? delivered/;
/** What a monitor printed: any text. */
const EVENT = /<event>[\s\S]*<\/event>/;

/** The task that the record in `line` ends, and when. */
function endIn(line: string): { id: string; time: number } | undefined {
  try {
    const { type, operation, content, timestamp } = JSON.parse(line);
    if (type !== "queue-operation" || operation !== "enqueue" || typeof content !== "string") return undefined;
    if (!content.startsWith("<task-notification>")) return undefined;
    if (!ENDED.test(content.replace(EVENT, "")) && !EXPIRED.test(content)) return undefined;
    const id = /<task-id>([^<]*)<\/task-id>/.exec(content)?.[1];
    return id === undefined ? undefined : { id, time: Date.parse(timestamp) };
  } catch {
    return undefined; // The first line can be cut, and the last one is still being written.
  }
}

/** The time of the last end of each task in `log`. */
function endsIn(log: Buffer): Map<string, number> {
  const ends = new Map<string, number>();
  for (let at = log.indexOf(ENQUEUED); at !== -1; ) {
    const start = log.lastIndexOf(NEWLINE, at) + 1;
    const newline = log.indexOf(NEWLINE, at);
    const lineEnd = newline === -1 ? log.length : newline;
    const end = endIn(log.toString("utf-8", start, lineEnd));
    if (end) ends.set(end.id, end.time);
    at = log.indexOf(ENQUEUED, lineEnd);
  }
  return ends;
}

const isCount = (n: unknown): boolean => Number.isSafeInteger(n) && (n as number) >= 0;

function isTask(task: BackgroundTask | null): boolean {
  if (typeof task?.id !== "string" || !["shell", "monitor", "agent"].includes(task.kind)) return false;
  return task.since === null || (isCount(task.since?.size) && Number.isFinite(task.since.time));
}

/** The list of this process, or null when there is none that can be read: then the next
 *  `Stop` writes a new one. */
export function parseBackgroundFile(json: string, createdAt: string): BackgroundFile | null {
  try {
    const file = JSON.parse(json) as BackgroundFile;
    return file.createdAt === createdAt && Array.isArray(file.tasks) && file.tasks.every(isTask) ? file : null;
  } catch {
    return null;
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
  const json = await readFile(backgroundPath(handle), "utf-8").catch(() => "");
  const file = parseBackgroundFile(json, createdAt);
  if (file?.logId !== logId || !file.isComplete) return null;
  const tasks = file.tasks.filter((task): task is RunningTask => task.since !== null);
  if (tasks.length === 0) return {};
  const from = Math.max(0, Math.min(...tasks.map(({ since }) => since.size)) - SLACK_BYTES);
  if (size - from > MAX_BYTES) return null;
  // A task that began after `size` was taken is of the next read.
  const ends = from < size ? endsIn(await readLog(from)) : new Map<string, number>();
  const count: BackgroundCount = {};
  for (const task of tasks) {
    const endedAt = ends.get(task.id);
    if (endedAt === undefined || !endsTask(task, endedAt)) count[task.kind] = (count[task.kind] ?? 0) + 1;
  }
  return count;
}
