/** The writers of `${YACO_HOME}/schedules.json`. Each one reads the file again under the
 *  lock, so of two changes at the same time both stay. */

import { randomUUID } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";

import { CliError, ErrCode } from "../errors.ts";
import { schedulesFile } from "../paths/index.ts";
import { withLock } from "../task/lock.ts";
import { checkScheduleInput, readSchedules, type Schedule, type ScheduleInput } from "./model.ts";
import { runsDir } from "./view.ts";

const LOCK_TIMEOUT_MS = 5000;

/** Run `task` alone: each change of the schedules or of their runs reads, then writes. */
export function exclusive<T>(task: () => Promise<T>): Promise<T> {
  return withLock(schedulesFile(), task, { timeoutMs: LOCK_TIMEOUT_MS, command: "yaco schedule" });
}

/** Replace a file in one step, so that a reader never sees a part of it. */
export async function writeScheduleJson(file: string, value: unknown): Promise<void> {
  const tmp = `${file}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600, flag: "wx" });
  await rename(tmp, file);
}

/** The schedule with this ID or this name. */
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
    const schedule = { id: randomUUID(), ...checkScheduleInput(value) };
    await writeScheduleJson(schedulesFile(), [...await readSchedules(), schedule]);
    return schedule;
  });
}

/** Change the given fields; the others stay. */
export function changeSchedule(ref: string, changes: Partial<ScheduleInput>): Promise<Schedule> {
  return exclusive(async () => {
    const schedules = await readSchedules();
    const old = findSchedule(schedules, ref);
    const schedule = { id: old.id, ...checkScheduleInput({ ...old, ...changes }) };
    await writeScheduleJson(schedulesFile(), schedules.map((s) => (s === old ? schedule : s)));
    return schedule;
  });
}

/** Delete a schedule and its last run. */
export function removeSchedule(ref: string): Promise<Schedule> {
  return exclusive(async () => {
    const schedules = await readSchedules();
    const schedule = findSchedule(schedules, ref);
    await writeScheduleJson(schedulesFile(), schedules.filter((s) => s !== schedule));
    await rm(runsDir(schedule.id), { recursive: true, force: true });
    return schedule;
  });
}
