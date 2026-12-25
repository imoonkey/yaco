/** -> See: `doc/main/cli/state-contract.md#background-work` */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { runningToolsDir } from "./live.ts";
import type { SessionState } from "./model.ts";

export type BackgroundKind = "shell" | "monitor" | "agent";

/** What a task is, in the words of the agent. */
export interface BackgroundText {
  description?: string;
  command?: string;
}

export interface BackgroundTask extends BackgroundText {
  id: string;
  kind: BackgroundKind;
  since: LogMoment | null;
}

export type BackgroundWork = BackgroundText & { kind: BackgroundKind };

type RunningTask = BackgroundTask & { since: LogMoment };

export interface LogMoment {
  size: number;
  time: number;
}

export interface BackgroundFile {
  createdAt: string;
  logId: string;
  isComplete: boolean;
  tasks: BackgroundTask[];
}

export type BackgroundCount = Partial<Record<BackgroundKind, number>>;

export const BACKGROUND_FILE = "background.json";
export const backgroundPath = (handle: string): string => join(runningToolsDir(handle), BACKGROUND_FILE);

/** A hook runs a moment after its event, so an end can be in the log before `since.size`,
 *  and large records after it. */
const SLACK_BYTES = 2 * 1024 * 1024;

/** An id is used once, so any end of it is the end. Only an agent runs and ends more than once
 * under one id: an end from before it was known to run is not its last. */
const endsTask = ({ kind, since }: RunningTask, endedAt: number): boolean => kind !== "agent" || endedAt >= since.time;

const MAX_BYTES = 6 * 1024 * 1024;

const ENQUEUED = Buffer.from('"type":"queue-operation"');
const NEWLINE = 0x0a;
const ENDED = /<status>(completed|failed|killed|stopped)<\/status>/;
const EXPIRED = /<event>\[Monitor expired after (?:\d+[dhms] )+with (?:no|\d+) events? delivered/;
const EVENT = /<event>[\s\S]*<\/event>/;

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

export function parseBackgroundFile(json: string, createdAt: string): BackgroundFile | null {
  try {
    const file = JSON.parse(json) as BackgroundFile;
    return file.createdAt === createdAt && file.tasks.every(isTask) ? file : null;
  } catch {
    return null;
  }
}

export async function readBackground(...from: Parameters<typeof readBackgroundWork>): Promise<BackgroundCount | null> {
  return countWork(await readBackgroundWork(...from));
}

export function countWork(work: BackgroundWork[] | null): BackgroundCount | null {
  if (work === null) return null;
  const count: BackgroundCount = {};
  for (const { kind } of work) count[kind] = (count[kind] ?? 0) + 1;
  return count;
}

export async function readBackgroundWork(
  { handle, createdAt }: SessionState,
  logId: string,
  size: number,
  readLog: (from: number) => Promise<Buffer>,
): Promise<BackgroundWork[] | null> {
  const json = await readFile(backgroundPath(handle), "utf-8").catch(() => "");
  const file = parseBackgroundFile(json, createdAt);
  if (file?.logId !== logId || !file.isComplete) return null;
  const tasks = file.tasks.filter((task): task is RunningTask => task.since !== null);
  if (tasks.length === 0) return [];
  const from = Math.max(0, Math.min(...tasks.map(({ since }) => since.size)) - SLACK_BYTES);
  if (size - from > MAX_BYTES) return null;
  const ends = from < size ? endsIn(await readLog(from)) : new Map<string, number>();
  const runs = (task: RunningTask) => {
    const endedAt = ends.get(task.id);
    return endedAt === undefined || !endsTask(task, endedAt);
  };
  return tasks.filter(runs).map(({ kind, description, command }) => ({ kind, description, command }));
}
