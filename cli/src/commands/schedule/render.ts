import type { ScheduleList, ScheduleView } from "../../lib/core/schedule/view.ts";

type ListContext = Omit<ScheduleList, "schedules"> & { isServerRunning: boolean };

export function renderList({ schedules, ...context }: ListContext & { schedules: ScheduleView[] }): string {
  const rows = schedules.length > 0 ? schedules.map(row) : ["no schedules"];
  return [...rows, `times are in ${context.timeZone}`, ...warning(context)].join("\n");
}

export function renderSchedule({ schedule, ...context }: ListContext & { schedule: ScheduleView }): string {
  return [row(schedule), `times are in ${context.timeZone}`, ...warning(context)].join("\n");
}

const warning = ({ isServerRunning }: ListContext): string[] =>
  isServerRunning ? [] : ["the YACO server does not run: no schedule starts until it does"];

function row({ name, project, provider, cron, enabled, nextRun, lastRun }: ScheduleView): string {
  const next = nextRun ? `next ${time(nextRun)}` : !enabled ? "off" : lastRun ? "no next time" : "missed";
  return `${name}  ${project}  ${provider}  "${cron}"  ${next}  ${lastText(lastRun)}`;
}

function lastText(run: ScheduleView["lastRun"]): string {
  if (!run) return "never ran";
  const { at, project, session, error, dueAt, skippedAt } = run;
  const outcome = error ? `error: ${error}` : session ?? (project ? "session closed" : "starting");
  const skipped = skippedAt ? `; skipped ${time(skippedAt)}, the last run still worked` : "";
  const late = dueAt ? ` (late, for ${time(dueAt)})` : "";
  return `last ${time(at)}${late} ${outcome}${skipped}`;
}

function time(iso: string): string {
  const date = new Date(iso);
  const two = (value: number) => String(value).padStart(2, "0");
  const day = date.toLocaleDateString("en-US", { weekday: "short" });
  return `${day} ${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}
