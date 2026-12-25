/** A reader takes no lock: each run file appears in one step, and a new one is there before an
 * old one goes. */

import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import type { SessionState } from "../agent/model.ts";
import { schedulesFile, scheduleRunsDir } from "../paths/index.ts";
import { nextCronTime, parseCron } from "./cron.ts";
import { readSchedules, type Schedule } from "./model.ts";

const MINUTE_MS = 60_000;
const START_LIMIT_MS = 2 * MINUTE_MS;
const TICK_LIMIT_MS = 2 * MINUTE_MS;
const LATE_LIMIT_MS = 12 * 60 * MINUTE_MS;

export interface RunResult {
  project?: string;
  provider?: string;
  session?: string;
  createdAt?: string;
  sessionId?: string;
  /** Why it did not go on in the session of the last run. */
  newBecause?: string;
  error?: string;
  /** The time that it is for, when it started late. */
  dueAt?: string;
  skippedAt?: string;
  /** Not there: the last run still worked. */
  skipReason?: string;
}

export interface Run extends RunResult {
  minute: number;
}

export interface RunView extends Pick<RunResult, "project" | "session" | "error" | "newBecause" | "dueAt" | "skippedAt" | "skipReason"> {
  at: string;
}

export interface ScheduleView extends Schedule {
  nextRun: string | null;
  lastRun: RunView | null;
  /** The newest first. */
  earlierRuns: RunView[];
}

export interface ScheduleList {
  timeZone: string;
  schedules: ScheduleView[];
}

export type RunSession = Pick<SessionState, "handle" | "createdAt" | "status" | "sessionId">;

export const runsDir = (id: string): string => join(scheduleRunsDir(), id);
export const runFile = (id: string, minute: number): string => join(runsDir(id), `${minute}.json`);
export const minuteOf = (date: Date): number => Math.floor(date.getTime() / MINUTE_MS);
export const hasResult = (run: Run): boolean => run.session !== undefined || run.error !== undefined;
export const isStarting = (run: Run, now: Date): boolean =>
  !hasResult(run) && now.getTime() - run.minute * MINUTE_MS < START_LIMIT_MS;
export const sessionOf = <S extends RunSession>(run: Run, sessions: S[]): S | undefined =>
  run.createdAt === undefined ? undefined : sessions.find((s) => s.createdAt === run.createdAt);

/** The session of the run, or the one in which its conversation is open now. */
const placeOf = (run: Run, sessions: RunSession[]): RunSession | undefined =>
  sessionOf(run, sessions) ?? (run.sessionId === undefined ? undefined : sessions.find((s) => s.sessionId === run.sessionId && s.status !== "crashed"));

const isMissing = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === "ENOENT";

export async function runMinutes(id: string): Promise<number[]> {
  try {
    return (await readdir(runsDir(id))).flatMap((file) => /^(\d+)\.json$/.exec(file)?.[1] ?? []).map(Number);
  } catch (err) {
    if (isMissing(err)) return [];
    throw err;
  }
}

/** A damaged file is a run without a result, as an empty one: an error here would stop the
 * schedule and hide the list. */
function parseRun(raw: string): RunResult {
  try {
    return (JSON.parse(raw) ?? {}) as RunResult;
  } catch {
    return {};
  }
}

async function readRun(id: string, minute: number): Promise<Run | null> {
  try {
    return { ...parseRun(await readFile(runFile(id, minute), "utf-8")), minute };
  } catch (err) {
    if (isMissing(err)) return null; // The schedule is gone, or its old runs are.
    throw err;
  }
}

/** The newest first. */
export async function readRuns(id: string): Promise<Run[]> {
  const runs = await Promise.all((await runMinutes(id)).map((minute) => readRun(id, minute)));
  return runs.filter((run) => run !== null).sort((a, b) => b.minute - a.minute);
}

export async function readLastRun(id: string): Promise<Run | null> {
  const minutes = await runMinutes(id);
  if (minutes.length === 0) return null;
  // Null: the schedule is gone. The newest file stays as long as it is there.
  return readRun(id, Math.max(...minutes));
}

function runView(run: Run, sessions: RunSession[], now: Date): RunView {
  const { project, newBecause, dueAt, skippedAt, skipReason } = run;
  const isLost = !hasResult(run) && !isStarting(run, now);
  return {
    at: new Date(run.minute * MINUTE_MS).toISOString(),
    project,
    session: placeOf(run, sessions)?.handle,
    error: isLost ? "The start was stopped before it had a result" : run.error,
    newBecause,
    dueAt,
    skippedAt,
    skipReason,
  };
}

function viewOf(schedule: Schedule, runs: Run[], sessions: RunSession[], now: Date): ScheduleView {
  const cron = schedule.enabled ? parseCron(schedule.cron) : null;
  const [lastRun = null, ...earlierRuns] = runs.map((run) => runView(run, sessions, now));
  return {
    ...schedule,
    nextRun: (cron && nextCronTime(cron, now)?.toISOString()) ?? null,
    lastRun,
    earlierRuns,
  };
}

export async function readScheduleView(
  schedule: Schedule, now: Date, readSessions: () => RunSession[],
): Promise<ScheduleView> {
  const runs = await readRuns(schedule.id);
  return viewOf(schedule, runs, readSessions(), now);
}

export const localTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** `readSessions` runs after the read of the runs, so the session of a run is in its answer. */
export async function readScheduleList(
  now: Date,
  readSessions: () => RunSession[] | Promise<RunSession[]>,
): Promise<ScheduleList> {
  const schedules = await readSchedules();
  const runs = await Promise.all(schedules.map(({ id }) => readRuns(id)));
  const sessions = await readSessions();
  return {
    timeZone: localTimeZone(),
    schedules: schedules.map((schedule, index) => viewOf(schedule, runs[index]!, sessions, now)),
  };
}

/** Its time is that of the last minute in which the scheduler ran. */
export const schedulerTickFile = (): string => join(scheduleRunsDir(), ".tick");

/** Its time is that of the last look for due schedules that came to its end. */
export const schedulerLookFile = (): string => join(scheduleRunsDir(), ".look");

async function changedAt(file: string): Promise<number | null> {
  try {
    return (await stat(file)).mtimeMs;
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

export async function isSchedulerRunning(now: Date): Promise<boolean> {
  const tick = await changedAt(schedulerTickFile());
  return tick !== null && now.getTime() - tick < TICK_LIMIT_MS;
}

/** The times after this one are new to the scheduler. A change of the schedules during a pause
 * ends the look back: a time from before it can be that of another cron text. */
export async function lookedUntil(now: Date): Promise<Date> {
  const beforeMinute = (time: number) => Math.floor(time / MINUTE_MS) * MINUTE_MS - 1;
  const [look, change] = await Promise.all([changedAt(schedulerLookFile()), changedAt(schedulesFile())]);
  const isPast = (time: number) => time <= now.getTime(); // The clock can go back.
  return new Date(Math.max(
    look !== null && isPast(look) ? look : beforeMinute(now.getTime()),
    change !== null && isPast(change) ? beforeMinute(change) : 0,
    now.getTime() - LATE_LIMIT_MS,
  ));
}
