/** -> See: `doc/main/cli/state-contract.md#background-work` */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { readLiveTurn, runningToolsDir } from "./live.ts";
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

/** What runs. `count` can be less than `running`: nothing says which task of Codex was refused. */
export interface BackgroundWork {
  running: (BackgroundText & { kind: BackgroundKind })[];
  count: BackgroundCount;
}

export type RunningTask = BackgroundTask & { since: LogMoment };

export interface LogMoment {
  size: number;
  time: number;
}

export interface BackgroundFile {
  createdAt: string;
  logId: string;
  isComplete: boolean;
  tasks: BackgroundTask[];
  /** How many of the tasks never began. Nothing says which. */
  refused?: number;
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

export const lookFrom = (tasks: RunningTask[], slack = SLACK_BYTES): number => Math.max(0, Math.min(...tasks.map(({ since }) => since.size)) - slack);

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

/** Codex waits for the hook of a start. Only a record that was half written then is before `since`. */
export const CODEX_SLACK_BYTES = 64 * 1024;

/** In a text of the log the quotes are escaped, so only a record itself matches. */
const COMMAND_END = /"type":"CommandExecution","id":"([^"]+)"/g;
const TURN_STOP = /"type":"turn_aborted"[^\n]*?"turn_id":"([^"]+)"/g;

const idsOf = (log: Buffer, record: RegExp): Set<string> => new Set([...log.toString("latin1").matchAll(record)].map(([, id]) => id!));
export const endedCommands = (log: Buffer): Set<string> => idsOf(log, COMMAND_END);

/** Without the commands of the open turn, which are its running tools. After a Stop of the user the
 * status is late, and the log tells it. */
async function runningCodexShells(session: SessionState, tasks: RunningTask[], log: Buffer): Promise<RunningTask[]> {
  const live = await readLiveTurn(session);
  const isOpen = live !== null && !idsOf(log, TURN_STOP).has(live.turn);
  const gone = new Set([...endedCommands(log), ...(isOpen ? live.tools.map(({ id }) => id) : [])]);
  return tasks.filter(({ id }) => !gone.has(id));
}

function runningClaudeWork(tasks: RunningTask[], log: Buffer): RunningTask[] {
  const ends = endsIn(log);
  return tasks.filter((task) => {
    const endedAt = ends.get(task.id);
    return endedAt === undefined || !endsTask(task, endedAt);
  });
}

function countKinds(tasks: BackgroundTask[]): BackgroundCount {
  const count: BackgroundCount = {};
  for (const { kind } of tasks) count[kind] = (count[kind] ?? 0) + 1;
  return count;
}

export const isRunning = (task: BackgroundTask): task is RunningTask => task.since !== null;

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
  return (await readBackgroundWork(...from))?.count ?? null;
}

export async function readBackgroundWork(
  session: SessionState,
  logId: string,
  size: number,
  readLog: (from: number) => Promise<Buffer>,
): Promise<BackgroundWork | null> {
  const json = await readFile(backgroundPath(session.handle), "utf-8").catch(() => "");
  const file = parseBackgroundFile(json, session.createdAt);
  if (file?.logId !== logId || !file.isComplete) return null;
  const tasks = file.tasks.filter(isRunning);
  if (tasks.length === 0) return { running: [], count: {} };
  const isCodex = session.provider === "codex";
  const from = lookFrom(tasks, isCodex ? CODEX_SLACK_BYTES : SLACK_BYTES);
  if (size - from > MAX_BYTES) return null;
  const log = from < size ? await readLog(from) : Buffer.alloc(0);
  const running = isCodex ? await runningCodexShells(session, tasks, log) : runningClaudeWork(tasks, log);
  const known = running.slice(file.refused ?? 0);
  return {
    running: known.length === 0 ? [] : running.map(({ kind, description, command }) => ({ kind, description, command })),
    count: countKinds(known),
  };
}
