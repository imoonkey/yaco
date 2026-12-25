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

function row({ name, project, provider, cron, session, enabled, nextRun, lastRun }: ScheduleView): string {
  const next = nextRun ? `next ${time(nextRun)}` : enabled ? "its time is over" : "off";
  return `${name}  ${project}  ${provider}  "${cron}"${session === "same" ? "  same session" : ""}  ${next}  ${lastText(lastRun)}`;
}

function lastText(run: ScheduleView["lastRun"]): string {
  if (!run) return "never ran";
  const { at, project, session, error, newBecause, dueAt, skippedAt, skipReason = "the last run still worked" } = run;
  const outcome = error ? `error: ${error}` : session ?? (project ? "session closed" : "starting");
  const fresh = newBecause ? ` (new session: ${newBecause})` : "";
  const skipped = skippedAt ? `; skipped ${time(skippedAt)}, ${skipReason}` : "";
  const late = dueAt ? ` (late, for ${time(dueAt)})` : "";
  return `last ${time(at)}${late} ${outcome}${fresh}${skipped}`;
}

function time(iso: string): string {
  const date = new Date(iso);
  const two = (value: number) => String(value).padStart(2, "0");
  const day = date.toLocaleDateString("en-US", { weekday: "short" });
  return `${day} ${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}
