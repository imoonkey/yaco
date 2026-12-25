/** The creation of `<id>/<epoch minute>.json` is the claim of that minute, so "Run now", the CLI
 * and the timer start one session in a minute, also after a restart. ->
 * See: `doc/main/cli/schedule.md` */

import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";

import { isResolvedSessionId, type SessionState, type SessionStatus } from "../agent/model.ts";
import { readStates } from "../agent/session-state.ts";
import { checkSessionAlive } from "../agent/tmux.ts";
import { CliError, ErrCode } from "../errors.ts";
import { readProjects } from "../paths/index.ts";
import { closeSession, isInUse } from "./close.ts";
import { goOn, lastConversation } from "./conversation.ts";
import { dueTime, readSchedules, type Schedule } from "./model.ts";
import { scheduledText } from "./send.ts";
import { startSession } from "./start.ts";
import { exclusive, writeRun } from "./store.ts";
import {
  hasResult, isStarting, minuteOf, readLastRun, readRuns, runFile, runMinutes, runsDir, sessionOf, type RunResult,
} from "./view.ts";

const SESSIONS_KEPT = 3;
/** More files only for sessions that are open, and for the last conversation. */
const RUNS_KEPT = 10;
const STILL_WORKS = "the last run still works";
const AT_WORK = new Set<SessionStatus>(["starting", "processing", "blocked"]);

export class RunRefused extends CliError {
  readonly isBusy: boolean;

  constructor(message: string, isBusy: boolean) {
    super(ErrCode.CONFLICT, message);
    this.isBusy = isBusy;
  }
}

/** After a restart of the computer, the state can be there without its session. */
const isAtWork = ({ status, handle }: SessionState): boolean => AT_WORK.has(status) && checkSessionAlive(handle) !== false;

async function claim(id: string, minute: number): Promise<void> {
  await mkdir(runsDir(id), { recursive: true, mode: 0o700 });
  await writeFile(runFile(id, minute), "", { mode: 0o600, flag: "wx" });
}

/** The conversation of a closed session stays in History. One that waits for the usage limit goes
 * on by itself after it, so only the newest may wait. */
async function closeOldRuns(id: string): Promise<void> {
  const [newest, ...older] = await readRuns(id);
  const isOver = (session: SessionState | undefined) => !session || session.status === "crashed" || Boolean(session.userAt);
  let kept = newest && !isOver(sessionOf(newest, readStates())) ? 1 : 0;
  const seen = new Set([newest?.createdAt]);
  const lastStarted = [newest, ...older].find((run) => run?.createdAt !== undefined);
  // One that a schedule opened again can have words of the user from before, and `userAt` does not tell.
  const mayClose = (session: SessionState) => session.spawnedBy === "schedule" && !session.resumedFrom && !isOver(session);
  for (const [index, run] of older.entries()) {
    const session = seen.has(run.createdAt) ? undefined : sessionOf(run, readStates());
    seen.add(run.createdAt);
    if (session && mayClose(session)) {
      const isWaiting = session.idleReason === "limit" && kept > 0;
      if (!isWaiting && ++kept <= SESSIONS_KEPT) continue;
      if (session.status !== "idle" || await isInUse(session)) continue;
      await closeSession(session.handle);
    }
    if (index + 1 >= RUNS_KEPT && run !== lastStarted) await rm(runFile(id, run.minute), { force: true });
  }
}

async function start(schedule: Schedule, now: Date): Promise<RunResult> {
  const two = (value: number) => String(value).padStart(2, "0");
  const stamp = `${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}`;
  try {
    const project = readProjects().find((p) => p.name === schedule.project);
    if (!project) throw new Error(`project "${schedule.project}" not found`);
    if (!existsSync(project.path)) throw new Error(`the folder of project "${project.name}" is gone: ${project.path}`);
    const isSame = schedule.session === "same";
    const last = isSame ? await goOn(schedule, project) : {};
    if ("refusal" in last) throw new RunRefused(last.refusal, true);
    const { handle, createdAt, sessionId } = "session" in last
      ? last.session
      : await startSession(schedule.provider, `${schedule.name}-${stamp}`, project.path, isSame ? scheduledText(schedule.prompt) : schedule.prompt);
    return {
      project: project.name, provider: schedule.provider, session: handle, createdAt,
      ...(isResolvedSessionId(sessionId) && { sessionId }),
      ...("newBecause" in last && { newBecause: last.newBecause }),
    };
  } catch (err) {
    if (err instanceof RunRefused) throw err;
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** Reads the schedule again, because it can change or go away while an earlier one starts. */
function claimRun(id: string, now: Date, dueOf: (schedule: Schedule) => Date | null): Promise<{ schedule: Schedule; due: Date }> {
  return exclusive(async () => {
    const schedule = (await readSchedules()).find((s) => s.id === id);
    const due = schedule && dueOf(schedule);
    if (!schedule || !due) throw new RunRefused("the schedule changed", false);
    const last = await readLastRun(id);
    const isSkipped = last?.skippedAt !== undefined && minuteOf(new Date(last.skippedAt)) >= minuteOf(due);
    if (isSkipped && minuteOf(due) < minuteOf(now)) throw new RunRefused("it was skipped", false);
    if (last && last.minute >= minuteOf(due)) throw new RunRefused("it already started in this minute", false);
    if (last) {
      const session = schedule.session === "same" ? (await lastConversation(id))?.session : sessionOf(last, readStates());
      if (isStarting(last, now) || (session && isAtWork(session))) throw new RunRefused(STILL_WORKS, true);
    }
    await claim(id, minuteOf(now));
    return { schedule, due };
  });
}

export async function runSchedule(
  id: string, now: Date, dueOf: (schedule: Schedule) => Date | null = () => now,
): Promise<RunResult> {
  const { schedule, due } = await claimRun(id, now, dueOf);
  const minute = minuteOf(now);
  const result = await start(schedule, now).catch(async (refused) => {
    await exclusive(() => rm(runFile(id, minute), { force: true }));
    throw refused;
  });
  if (minuteOf(due) < minute) result.dueAt = due.toISOString();
  await exclusive(async () => {
    // The schedule can be deleted during the start, and its runs go with it.
    if ((await runMinutes(id)).includes(minute)) await writeRun(id, { minute, ...result });
  });
  await closeOldRuns(id).catch((err: Error) => console.error(`yaco: cannot close the old sessions of ${schedule.name}: ${err.message}`));
  return result;
}

function noteSkip(id: string, now: Date, reason: string): Promise<void> {
  return exclusive(async () => {
    const last = await readLastRun(id);
    if (!last || !hasResult(last)) return;
    await writeRun(id, { ...last, skippedAt: now.toISOString(), skipReason: reason === STILL_WORKS ? undefined : reason });
  });
}

/** One run for all the times of a schedule after `since`. */
export async function runDue(since: Date, now: Date): Promise<string[]> {
  const errors: string[] = [];
  for (const schedule of await readSchedules()) {
    const { id, name } = schedule;
    const due = dueTime(schedule, since, now);
    if (!due) continue;
    const sameDue = (present: Schedule) => (dueTime(present, since, now)?.getTime() === due.getTime() ? due : null);
    try {
      await runSchedule(id, now, sameDue).catch((err) => {
        if (!(err instanceof RunRefused)) throw err;
        return err.isBusy ? noteSkip(id, now, err.message) : undefined;
      });
    } catch (err) {
      errors.push(`${name}: ${err instanceof Error ? err.message : err}`);
    }
  }
  return errors;
}
