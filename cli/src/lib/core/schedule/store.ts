/** Each writer reads the file again under the lock, so of two changes at the same time both stay. */

import { existsSync, readFileSync } from "node:fs";
import { rename, rm, writeFile } from "node:fs/promises";

import { CliError, ErrCode } from "../errors.ts";
import { keepLastGood } from "../last-good.ts";
import { schedulesFile } from "../paths/index.ts";
import { withLock } from "../task/lock.ts";
import { uniqueName } from "../unique-name.ts";
import { checkScheduleInput, readSchedules, type Schedule, type ScheduleInput } from "./model.ts";
import { runFile, runsDir, type Run } from "./view.ts";

const LOCK_TIMEOUT_MS = 5000;

export function exclusive<T>(task: () => Promise<T>): Promise<T> {
  return withLock(schedulesFile(), task, { timeoutMs: LOCK_TIMEOUT_MS, command: "yaco schedule" });
}

export async function writeScheduleJson(file: string, value: unknown): Promise<void> {
  const tmp = `${file}.${uniqueName()}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600, flag: "wx", flush: true });
  await rename(tmp, file);
}

export const writeRun = (id: string, { minute, ...result }: Run): Promise<void> => writeScheduleJson(runFile(id, minute), result);

/** Call it after a read of the file under the same lock. */
async function writeSchedules(schedules: Schedule[]): Promise<void> {
  const file = schedulesFile();
  if (existsSync(file)) keepLastGood(file, readFileSync(file, "utf-8"));
  await writeScheduleJson(file, schedules);
}

export function findSchedule(schedules: Schedule[], ref: string): Schedule {
  const byId = schedules.find((s) => s.id === ref);
  if (byId) return byId;
  const [first, ...others] = schedules.filter((s) => s.name === ref);
  if (!first) throw new CliError(ErrCode.NOT_FOUND, `schedule not found: ${ref}`);
  if (others.length > 0) {
    const ids = [first, ...others].map(({ id, project }) => `${id} (${project})`).join(", ");
    throw new CliError(ErrCode.CONFLICT, `more than one schedule has the name "${ref}"; use an id: ${ids}`);
  }
  return first;
}

export function addSchedule(value: unknown): Promise<Schedule> {
  return exclusive(async () => {
    const schedule = { id: process.getBuiltinModule("node:crypto").randomUUID(), ...checkScheduleInput(value) };
    await writeSchedules([...await readSchedules(), schedule]);
    return schedule;
  });
}

export function changeSchedule(ref: string, changes: Partial<ScheduleInput>): Promise<Schedule> {
  return exclusive(async () => {
    const schedules = await readSchedules();
    const old = findSchedule(schedules, ref);
    const isNewTime = changes.cron !== undefined || changes.enabled !== undefined;
    const schedule = { id: old.id, ...checkScheduleInput({ ...old, ...changes }, isNewTime) };
    await writeSchedules(schedules.map((s) => (s === old ? schedule : s)));
    return schedule;
  });
}

export function removeSchedule(ref: string): Promise<Schedule> {
  return exclusive(async () => {
    const schedules = await readSchedules();
    const schedule = findSchedule(schedules, ref);
    await writeSchedules(schedules.filter((s) => s !== schedule));
    await rm(runsDir(schedule.id), { recursive: true, force: true });
    return schedule;
  });
}
