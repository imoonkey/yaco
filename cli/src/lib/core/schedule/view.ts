/** A reader takes no lock: each run file appears in one step, and a new one is there before an
 * old one goes. */

import { mkdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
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
  session?: string;
  createdAt?: string;
  error?: string;
  /** The time that it is for, when it started late. */
  dueAt?: string;
  skippedAt?: string;
}

export interface Run extends RunResult {
  minute: number;
}

export interface ScheduleView extends Schedule {
  nextRun: string | null;
  lastRun: {
    at: string;
    project?: string;
    session?: string;
    error?: string;
    dueAt?: string;
    skippedAt?: string;
  } | null;
}

export interface ScheduleList {
  timeZone: string;
  schedules: ScheduleView[];
}

export type RunSession = Pick<SessionState, "handle" | "createdAt" | "status">;

export const runsDir = (id: string): string => join(scheduleRunsDir(), id);
export const minuteOf = (date: Date): number => Math.floor(date.getTime() / MINUTE_MS);
export const hasResult = (run: Run): boolean => run.session !== undefined || run.error !== undefined;
export const isStarting = (run: Run, now: Date): boolean =>
  !hasResult(run) && now.getTime() - run.minute * MINUTE_MS < START_LIMIT_MS;
export const sessionOf = <S extends RunSession>(run: Run, sessions: S[]): S | undefined =>
  run.createdAt === undefined ? undefined : sessions.find((s) => s.createdAt === run.createdAt);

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
    return { ...parseRun(await readFile(join(runsDir(id), `${minute}.json`), "utf-8")), minute };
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
  return (await readRuns(id))[0] ?? null;
}

function viewOf(schedule: Schedule, last: Run | null, sessions: RunSession[], now: Date): ScheduleView {
  const cron = schedule.enabled ? parseCron(schedule.cron) : null;
  const isLost = last && !hasResult(last) && !isStarting(last, now);
  return {
    ...schedule,
    nextRun: (cron && nextCronTime(cron, now)?.toISOString()) ?? null,
    lastRun: last && {
      at: new Date(last.minute * MINUTE_MS).toISOString(),
      project: last.project,
      session: sessionOf(last, sessions)?.handle,
      error: isLost ? "The start was stopped before it had a result" : last.error,
      dueAt: last.dueAt,
      skippedAt: last.skippedAt,
    },
  };
}

export async function readScheduleView(
  schedule: Schedule, now: Date, readSessions: () => RunSession[],
): Promise<ScheduleView> {
  const last = await readLastRun(schedule.id);
  return viewOf(schedule, last, readSessions(), now);
}

export const localTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** `readSessions` runs after the read of the runs, so the session of a run is in its answer. */
export async function readScheduleList(
  now: Date,
  readSessions: () => RunSession[] | Promise<RunSession[]>,
): Promise<ScheduleList> {
  const schedules = await readSchedules();
  const runs = await Promise.all(schedules.map(({ id }) => readLastRun(id)));
  const sessions = await readSessions();
  return {
    timeZone: localTimeZone(),
    schedules: schedules.map((schedule, index) => viewOf(schedule, runs[index] ?? null, sessions, now)),
  };
}

const tickFile = (): string => join(scheduleRunsDir(), ".tick");

/** Its time is that of the last look, and its text says that the scheduler stopped. */
export function writeTick(lookedAt: Date, text: "" | "stopped" = ""): void {
  mkdirSync(scheduleRunsDir(), { recursive: true, mode: 0o700 });
  writeFileSync(tickFile(), text);
  utimesSync(tickFile(), lookedAt, lookedAt);
}

export function stopTick(): void {
  const tick = statSync(tickFile(), { throwIfNoEntry: false });
  if (tick) writeTick(tick.mtime, "stopped");
}

async function changedAt(file: string): Promise<number | null> {
  try {
    return (await stat(file)).mtimeMs;
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

export async function isSchedulerRunning(now: Date): Promise<boolean> {
  const tick = await changedAt(tickFile());
  return tick !== null && now.getTime() - tick < TICK_LIMIT_MS && (await readFile(tickFile(), "utf-8")) === "";
}

/** The times after this one are new to the scheduler. A change of the schedules during a pause
 * ends the look back: a time from before it can be that of another cron text. */
export async function lookedUntil(now: Date): Promise<Date> {
  const beforeMinute = (time: number) => Math.floor(time / MINUTE_MS) * MINUTE_MS - 1;
  const [tick, change] = await Promise.all([changedAt(tickFile()), changedAt(schedulesFile())]);
  const isPast = (time: number) => time <= now.getTime(); // The clock can go back.
  return new Date(Math.max(
    tick !== null && isPast(tick) ? tick : beforeMinute(now.getTime()),
    change !== null && isPast(change) ? beforeMinute(change) : 0,
    now.getTime() - LATE_LIMIT_MS,
  ));
}
