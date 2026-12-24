/** What a schedule did last and does next.
 *
 *  `${YACO_HOME}/schedule-runs/<id>/<epoch minute>.json` is the last run of a schedule. A
 *  reader takes no lock: each file appears in one step, and a new run is there before the
 *  old one goes. */

import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import type { SessionState } from "../agent/model.ts";
import { scheduleRunsDir } from "../paths/index.ts";
import { nextCronTime, parseCron } from "./cron.ts";
import { readSchedules, type Schedule } from "./model.ts";

const MINUTE_MS = 60_000;
/** A run that has no result this long after its minute has lost the process that started it. */
const START_LIMIT_MS = 2 * MINUTE_MS;
/** The server touches the tick file each minute. */
const TICK_LIMIT_MS = 2 * MINUTE_MS;

/** What the claim file holds. It is empty until the start has a result. */
export interface RunResult {
  project?: string;
  session?: string;
  /** Identifies the session after a rename. */
  createdAt?: string;
  error?: string;
  /** The last time that was skipped because this run was still at work. */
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
    /** The present name of the session; absent when it is closed. */
    session?: string;
    error?: string;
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

export async function readLastRun(id: string): Promise<Run | null> {
  const minutes = await runMinutes(id);
  if (minutes.length === 0) return null;
  const minute = Math.max(...minutes);
  let raw: string;
  try {
    raw = await readFile(join(runsDir(id), `${minute}.json`), "utf-8");
  } catch (err) {
    if (isMissing(err)) return readLastRun(id); // A newer run replaced it, or the schedule is gone.
    throw err;
  }
  return { ...(raw ? JSON.parse(raw) as RunResult : {}), minute };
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
      skippedAt: last.skippedAt,
    },
  };
}

/** One schedule, whatever state the runs of the others are in. */
export async function readScheduleView(
  schedule: Schedule, now: Date, readSessions: () => RunSession[],
): Promise<ScheduleView> {
  const last = await readLastRun(schedule.id);
  return viewOf(schedule, last, readSessions(), now);
}

export const localTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** All schedules, for the dialog and for `yaco schedule list`. `readSessions` runs after the
 *  read of the runs, so the session of a run is in its answer. */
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

/** The timer of the server touches this file at each minute, and deletes it when it stops. */
export const schedulerTickFile = (): string => join(scheduleRunsDir(), ".tick");

/** True when a server starts the runs of this YACO_HOME. */
export async function isSchedulerRunning(now: Date): Promise<boolean> {
  try {
    return now.getTime() - (await stat(schedulerTickFile())).mtimeMs < TICK_LIMIT_MS;
  } catch (err) {
    if (isMissing(err)) return false;
    throw err;
  }
}
