export interface Cron {
  minutes: Set<number>;
  hours: Set<number>;
  days: Set<number>;
  months: Set<number>;
  weekdays: Set<number>;
  eitherDay: boolean;
  /** Only of a time with a date, which comes one time. */
  year?: number;
  /** The hour field names hours. Each time then comes one time in a day, also over a clock
   * change. With `*` it follows the clock: a time that the change removes is lost, and one that
   * it repeats comes again. */
  fixedHours: boolean;
}

const FIELD_COUNT = 5;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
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

const DATE = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)$/;

export const isDate = (text: string): boolean => DATE.test(text.trim());

/** A cron text, or a time with a date: `2026-12-26 09:00`. */
export function parseCron(text: string): Cron | null {
  const [, year, ...parts] = DATE.exec(text.trim()) ?? [];
  if (year !== undefined) {
    const [month, day, hour, minute] = parts;
    const cron = parseCron(`${minute} ${hour} ${day} ${month} *`);
    return cron && { ...cron, year: Number(year) };
  }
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
  return {
    minutes, hours, days, months, weekdays,
    eitherDay: !day.startsWith("*") && !weekday.startsWith("*"),
    fixedHours: !hour.startsWith("*"),
  };
}

const floorToMinute = (date: Date): number => Math.floor(date.getTime() / MINUTE_MS) * MINUTE_MS;

function matchesDay(cron: Cron, date: Date): boolean {
  if (cron.year !== undefined && cron.year !== date.getFullYear()) return false;
  if (!cron.months.has(date.getMonth() + 1)) return false;
  const day = cron.days.has(date.getDate());
  const weekday = cron.weekdays.has(date.getDay());
  return cron.eitherDay ? day || weekday : day && weekday;
}

function skippedMinutes(date: Date): number {
  return Math.max(0, new Date(date.getTime() - DAY_MS).getTimezoneOffset() - date.getTimezoneOffset());
}

export function matchesCron(cron: Cron, date: Date): boolean {
  if (!matchesDay(cron, date)) return false;
  const now = date.getHours() * 60 + date.getMinutes();
  const matchesTime = (time: number) => cron.hours.has(Math.floor(time / 60)) && cron.minutes.has(time % 60);
  if (!cron.fixedHours) return matchesTime(now);
  // `Date` moves a local time that does not exist forward, and takes the first of two.
  const comesNow = (time: number) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, time).getTime() === floorToMinute(date);
  return [now, now - skippedMinutes(date)].some((time) => matchesTime(time) && comesNow(time));
}

/** The last one after `since`, until `now`. */
export function lastCronTime(cron: Cron, since: Date, now: Date): Date | null {
  for (let time = floorToMinute(now); time > since.getTime(); time -= MINUTE_MS) {
    const date = new Date(time);
    if (matchesCron(cron, date)) return date;
  }
  return null;
}

/** Null when there is none. It goes through the real minutes of a day, so it agrees with
 * `matchesCron` over a clock change. */
export function nextCronTime(cron: Cron, after: Date): Date | null {
  const first = floorToMinute(after) + MINUTE_MS;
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
