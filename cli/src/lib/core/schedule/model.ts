/** The schedules of the user: `${YACO_HOME}/schedules.json`, one private file. A file with
 *  one row that is not valid is an error as a whole, and it stays as it is. */

import { readFile } from "node:fs/promises";

import { providerCatalog } from "../agent/provider-catalog.ts";
import { CliError, ErrCode } from "../errors.ts";
import { readProjects, schedulesFile } from "../paths/index.ts";
import { matchesCron, nextCronTime, parseCron } from "./cron.ts";

export interface ScheduleInput {
  name: string;
  project: string;
  provider: string;
  prompt: string;
  /** Five cron fields, in the time zone of this computer. */
  cron: string;
  enabled: boolean;
}

export interface Schedule extends ScheduleInput {
  id: string;
}

/** The start of the session name, so it has the characters that a handle permits. */
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/;
/** As `randomUUID` writes it. */
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const isScheduleId = (text: string): boolean => UUID.test(text);
/** The prompt is an argument of one tmux command, and tmux refuses one near 16 KB. */
const PROMPT_MAX_QUOTED_BYTES = 8 * 1024;
/** `'` becomes `'\''` in that command. */
const EXTRA_BYTES_PER_QUOTE = 3;

function quotedBytes(prompt: string): number {
  return Buffer.byteLength(prompt) + EXTRA_BYTES_PER_QUOTE * (prompt.split("'").length - 1);
}

/** The schedule in `value`, or the reason why it is not one. It does not look at the
 *  projects and the providers: these can go away after a schedule is saved. */
function parseFields(value: unknown): ScheduleInput | string {
  const { name, project, provider, prompt, cron, enabled } = (value ?? {}) as Record<string, unknown>;
  if (typeof name !== "string" || !NAME.test(name)) {
    return 'the name must have 1 to 40 letters, digits, "-" or "_", and start with a letter or a digit';
  }
  if (typeof enabled !== "boolean") return "enabled must be true or false";
  if (typeof project !== "string") return "project required";
  if (typeof provider !== "string") return "provider required";
  if (typeof prompt !== "string" || !prompt.trim()) return "the prompt is empty";
  if (prompt.startsWith("-")) return 'the prompt must not start with "-": the agent reads that as an option';
  if (prompt.includes("\0")) return "the prompt has a NUL character";
  if (quotedBytes(prompt) > PROMPT_MAX_QUOTED_BYTES) {
    return "the prompt is too long: the limit is 8 KB, and a single quote counts as 4 bytes";
  }
  const parsed = typeof cron === "string" ? parseCron(cron) : null;
  if (!parsed) return "the time is not a cron text with 5 fields";
  if (!nextCronTime(parsed, new Date())) return "this time never comes";
  return { name, project, provider, prompt, cron: (cron as string).trim(), enabled };
}

/** The schedule in `value`, which a caller sent. Throws INVALID with the reason. */
export function checkScheduleInput(value: unknown): ScheduleInput {
  const input = parseFields(value);
  if (typeof input === "string") throw new CliError(ErrCode.INVALID, input);
  const { name, project, provider, enabled } = input;
  if (isScheduleId(name)) throw new CliError(ErrCode.INVALID, "the name must not look like an id");
  // A schedule of a removed project can still be turned off.
  if (enabled && !readProjects().some((p) => p.name === project)) {
    throw new CliError(ErrCode.INVALID, `project "${project}" not found`);
  }
  if (!providerCatalog().some((p) => p.id === provider)) {
    throw new CliError(ErrCode.INVALID, "unknown agent provider");
  }
  return input;
}

/** The rows of the file. The ID is the name of a folder, so it must be a UUID. */
function parseRows(rows: unknown): Schedule[] | string {
  if (!Array.isArray(rows)) return "it is not a list";
  const ids = new Set<string>();
  const schedules: Schedule[] = [];
  for (const [index, row] of rows.entries()) {
    const input = parseFields(row);
    if (typeof input === "string") return `row ${index + 1}: ${input}`;
    const { id } = row as { id?: unknown };
    if (typeof id !== "string" || !isScheduleId(id) || ids.has(id)) {
      return `row ${index + 1}: the id must be a UUID that no other row has`;
    }
    ids.add(id);
    schedules.push({ id, ...input });
  }
  return schedules;
}

export async function readSchedules(): Promise<Schedule[]> {
  const file = schedulesFile();
  let raw: string;
  try {
    raw = await readFile(file, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  let rows: unknown = null;
  try { rows = JSON.parse(raw); } catch { /* reported below */ }
  const schedules = parseRows(rows);
  if (typeof schedules === "string") {
    throw new CliError(ErrCode.ENV, `${file} is not a valid schedule file: ${schedules}`);
  }
  return schedules;
}

/** True when the schedule is on and has the minute of `now` as a time. */
export function isDue({ enabled, cron }: Schedule, now: Date): boolean {
  const parsed = parseCron(cron);
  return enabled && parsed !== null && matchesCron(parsed, now);
}
