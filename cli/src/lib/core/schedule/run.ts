/** Runs of schedules.
 *
 *  The creation of `${YACO_HOME}/schedule-runs/<id>/<epoch minute>.json` is the claim of
 *  that minute, so "Run now", the CLI and the timer start one session in a minute, also
 *  after a restart. A missed time is lost. */

import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { SessionStatus } from "../agent/model.ts";
import { readStates } from "../agent/session-state.ts";
import { CliError, ErrCode } from "../errors.ts";
import { readProjects } from "../paths/index.ts";
import { isDue, readSchedules, type Schedule } from "./model.ts";
import { startSession } from "./start.ts";
import { exclusive, writeScheduleJson } from "./store.ts";
import {
  hasResult, isStarting, minuteOf, readLastRun, runMinutes, runsDir, sessionOf, type RunResult,
} from "./view.ts";

const AT_WORK = new Set<SessionStatus>(["starting", "processing", "blocked"]);

/** A run that did not start, and is not an error: `isBusy` when the last one still works. */
export class RunRefused extends CliError {
  readonly isBusy: boolean;

  constructor(message: string, isBusy: boolean) {
    super(ErrCode.CONFLICT, message);
    this.isBusy = isBusy;
  }
}

const runFile = (id: string, minute: number): string => join(runsDir(id), `${minute}.json`);

async function claim(id: string, minute: number): Promise<void> {
  await mkdir(runsDir(id), { recursive: true, mode: 0o700 });
  await writeFile(runFile(id, minute), "", { mode: 0o600, flag: "wx" });
  const older = (await runMinutes(id)).filter((other) => other < minute);
  await Promise.all(older.map((other) => rm(runFile(id, other), { force: true })));
}

async function start(schedule: Schedule, now: Date): Promise<RunResult> {
  const two = (value: number) => String(value).padStart(2, "0");
  const stamp = `${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}`;
  try {
    const project = readProjects().find((p) => p.name === schedule.project);
    if (!project) throw new Error(`project "${schedule.project}" not found`);
    if (!existsSync(project.path)) throw new Error(`the folder of project "${project.name}" is gone: ${project.path}`);
    const { handle, createdAt } = await startSession(
      schedule.provider, `${schedule.name}-${stamp}`, project.path, schedule.prompt,
    );
    return { project: project.name, session: handle, createdAt };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** Claim the minute of `now` for a run. The schedule is read again, because it can change
 *  or go away while an earlier one starts. */
function claimRun(id: string, now: Date, isWanted: (schedule: Schedule) => boolean): Promise<Schedule> {
  return exclusive(async () => {
    const schedule = (await readSchedules()).find((s) => s.id === id);
    if (!schedule || !isWanted(schedule)) throw new RunRefused("the schedule changed", false);
    const last = await readLastRun(id);
    if (last && last.minute >= minuteOf(now)) throw new RunRefused("it already started in this minute", false);
    if (last) {
      const session = sessionOf(last, readStates());
      if (isStarting(last, now) || (session && AT_WORK.has(session.status))) {
        throw new RunRefused("the last run still works", true);
      }
    }
    await claim(id, minuteOf(now));
    return schedule;
  });
}

/** Start a schedule now. Throws `RunRefused` when its last run still works, when it
 *  started in this minute, or when it is gone or `isWanted` is false for it. A start that
 *  fails is a run with an error. */
export async function runSchedule(
  id: string, now: Date, isWanted: (schedule: Schedule) => boolean = () => true,
): Promise<RunResult> {
  const result = await start(await claimRun(id, now, isWanted), now);
  await exclusive(async () => {
    // The schedule can be deleted during the start, and its runs go with it.
    if ((await runMinutes(id)).includes(minuteOf(now))) await writeScheduleJson(runFile(id, minuteOf(now)), result);
  });
  return result;
}

function noteSkip(id: string, now: Date): Promise<void> {
  return exclusive(async () => {
    const last = await readLastRun(id);
    if (!last || !hasResult(last)) return;
    const { minute, ...result } = last;
    await writeScheduleJson(runFile(id, minute), { ...result, skippedAt: now.toISOString() });
  });
}

/** Start each schedule that is due at `now`. Returns the errors that are not in a run. */
export async function runDue(now: Date): Promise<string[]> {
  const due = (schedule: Schedule) => isDue(schedule, now);
  const errors: string[] = [];
  for (const { id, name } of (await readSchedules()).filter(due)) {
    try {
      await runSchedule(id, now, due).catch((err) => {
        if (!(err instanceof RunRefused)) throw err;
        return err.isBusy ? noteSkip(id, now) : undefined;
      });
    } catch (err) {
      errors.push(`${name}: ${err instanceof Error ? err.message : err}`);
    }
  }
  return errors;
}
