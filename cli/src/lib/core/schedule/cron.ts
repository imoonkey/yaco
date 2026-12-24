/** Cron times with five fields: minute, hour, day of month, month, day of week.
 *  A field is `*`, a number, a range `a-b`, a step `/n` after `*` or a range, or a list of
 *  these. All times are in the time zone of this computer. */

export interface Cron {
  minutes: Set<number>;
  hours: Set<number>;
  days: Set<number>;
  months: Set<number>;
  weekdays: Set<number>;
  /** True when both day fields are set. As in cron, one that matches is then enough. */
  eitherDay: boolean;
}

const FIELD_COUNT = 5;
const MINUTE_MS = 60_000;
/** 29 February can be this far away: 2100 is not a leap year. */
const SEARCH_DAYS = 8 * 366 + 1;

function parseField(text: string, min: number, max: number): Set<number> | null {
  const values = new Set<number>();
  for (const part of text.split(",")) {
    const match = /^(?:\*|(\d{1,2})(?:-(\d{1,2}))?)(?:\/(\d{1,2}))?$/.exec(part);
    if (!match) return null;
    const [, first, last, stepText] = match;
    const isRange = first === undefined || last !== undefined;
    if (stepText !== undefined && !isRange) return null;
    const from = first === undefined ? min : Number(first);
    const to = first === undefined ? max : Number(last ?? first);
    const step = Number(stepText ?? 1);
    if (from < min || to > max || from > to || step < 1) return null;
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return values;
}

/** The parsed times, or null when `text` is not a cron text. */
export function parseCron(text: string): Cron | null {
  const fields = text.trim().split(/\s+/);
  if (fields.length !== FIELD_COUNT) return null;
  const [minute, hour, day, month, weekday] = fields as [string, string, string, string, string];
  const minutes = parseField(minute, 0, 59);
  const hours = parseField(hour, 0, 23);
  const days = parseField(day, 1, 31);
  const months = parseField(month, 1, 12);
  const weekdays = parseField(weekday, 0, 7);
  if (!minutes || !hours || !days || !months || !weekdays) return null;
  if (weekdays.has(7)) weekdays.add(0);
  return { minutes, hours, days, months, weekdays, eitherDay: !day.startsWith("*") && !weekday.startsWith("*") };
}

function matchesDay(cron: Cron, date: Date): boolean {
  if (!cron.months.has(date.getMonth() + 1)) return false;
  const day = cron.days.has(date.getDate());
  const weekday = cron.weekdays.has(date.getDay());
  return cron.eitherDay ? day || weekday : day && weekday;
}

export function matchesCron(cron: Cron, date: Date): boolean {
  return cron.minutes.has(date.getMinutes()) && cron.hours.has(date.getHours()) && matchesDay(cron, date);
}

/** The first matching minute after `after`, or null when there is none. It goes through
 *  the real minutes of a day, so a clock change needs no rule of its own. */
export function nextCronTime(cron: Cron, after: Date): Date | null {
  const first = (Math.floor(after.getTime() / MINUTE_MS) + 1) * MINUTE_MS;
  for (let offset = 0; offset < SEARCH_DAYS; offset++) {
    const day = new Date(after.getFullYear(), after.getMonth(), after.getDate() + offset);
    if (!matchesDay(cron, day)) continue;
    const end = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime();
    for (let time = Math.max(day.getTime(), first); time < end; time += MINUTE_MS) {
      const date = new Date(time);
      if (matchesCron(cron, date)) return date;
    }
  }
  return null;
}
