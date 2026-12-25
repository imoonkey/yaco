/** -> See: `doc/main/cli/schedule.md` */

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { CLAUDE_IDENTITY } from "../../lib/core/agent/provider-catalog.ts";
import { readStates } from "../../lib/core/agent/session-state.ts";
import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { readProjects } from "../../lib/core/paths/index.ts";
import { findProjectForCwd } from "../../lib/core/project/find-cwd.ts";
import { dual } from "../../lib/core/render.ts";
import { ok, type Result } from "../../lib/core/result.ts";
import { isDate } from "../../lib/core/schedule/cron.ts";
import { readSchedules, type Schedule, type ScheduleInput } from "../../lib/core/schedule/model.ts";
import { runDue, runSchedule } from "../../lib/core/schedule/run.ts";
import { addSchedule, changeSchedule, findSchedule, removeSchedule } from "../../lib/core/schedule/store.ts";
import { isSchedulerRunning, localTimeZone, readScheduleList, readScheduleView } from "../../lib/core/schedule/view.ts";
import { renderList, renderSchedule } from "./render.ts";

const HELP = `yaco schedule — agent sessions that start at set times

Usage:
  yaco schedule list
  yaco schedule add <name> (--cron "<cron>" | --at "<date> <time>") (--prompt <text> | --file <path> | --stdin) [options]
  yaco schedule set <name|id> [--name <name>] [--cron | --at] [--prompt | --file | --stdin] [--on] [options]
  yaco schedule rm  <name|id>
  yaco schedule run <name|id>

Subcommands:
  list    The schedules of all projects: next time, last run, time zone.
  add     Create a schedule. It is on, unless --off is there.
  set     Change the given fields; the others stay.
  rm      Delete a schedule. Its sessions stay.
  run     Start it now, also when it is off. Refused while its last run works.

Options:
  --cron "<cron>"      minute hour day-of-month month day-of-week, in the time zone of this
                       computer. "0 9 * * 1-5" is 09:00 from Monday to Friday,
                       "*/30 * * * *" is each 30 minutes
  --at "<date> <time>" One time, such as "2027-01-31 09:00"
  --prompt <text>      The prompt of the session (8 KB or less)
  --file <path>        Read the prompt from a file
  --stdin              Read the prompt from stdin
  --project <name>     Default for add: the project of the current directory
  --session <which>    new: each run in a new session (default). same: all runs in one, which
                       is opened again when it was closed. Its context grows with each run,
                       and the agent compacts it
  --provider <id>      Default for add: ${CLAUDE_IDENTITY.id}
  --on, --off          Turn it on or off
  --json               Emit the {ok,data}/{ok,error} envelope

The YACO server starts the runs. When it was down or the computer slept, one run starts late,
up to 12 hours after its time. A run whose time comes while the last one works is skipped.
The sessions of the last 3 runs stay open. An older one is closed when it is done, unless you
wrote to it, pinned it or have it open in a terminal, or it has an open question, a session
that it started, or work in the background. One that you read stays for a day after its end.
The conversation stays in the history.
`;

const FLAG = { type: "boolean" } as const;
const TEXT = { type: "string" } as const;
const FIELDS = { cron: TEXT, at: TEXT, prompt: TEXT, file: TEXT, stdin: FLAG, project: TEXT, provider: TEXT, session: TEXT, off: FLAG } as const;
const OPTIONS = {
  list: {},
  add: FIELDS,
  set: { ...FIELDS, name: TEXT, on: FLAG },
  rm: {},
  run: { due: TEXT, since: TEXT },
} as const;

type Command = keyof typeof OPTIONS;
interface Values {
  json?: boolean; help?: boolean;
  name?: string; cron?: string; at?: string; project?: string; provider?: string; session?: string;
  prompt?: string; file?: string; stdin?: boolean;
  on?: boolean; off?: boolean; due?: string; since?: string;
}

const DUE_LIMIT_MS = 2 * 60_000;

const usage = (message: string): CliError =>
  new CliError(ErrCode.USAGE, `${message}. Run \`yaco schedule --help\`.`);

function parse(command: Command, argv: string[]): { values: Values; positionals: string[] } {
  try {
    return parseArgs({
      args: argv,
      options: { ...OPTIONS[command], json: FLAG, help: { type: "boolean", short: "h" } },
      allowPositionals: true,
    }) as { values: Values; positionals: string[] };
  } catch (err) {
    throw usage((err as Error).message.replace(/\.$/, ""));
  }
}

export async function handleSchedule(argv: string[], opts: { json: boolean }): Promise<Result<unknown>> {
  const [command, ...rest] = argv;
  if (command === undefined || command === "--help" || command === "-h") return ok({ help: HELP });
  if (!Object.hasOwn(OPTIONS, command)) throw usage(`unknown subcommand: schedule ${command}`);
  const { values, positionals } = parse(command as Command, rest);
  if (values.help) return ok({ help: HELP });
  const json = opts.json || values.json === true;

  const isWithoutRef = command === "list" || values.due !== undefined;
  if (positionals.length !== (isWithoutRef ? 0 : 1)) {
    throw usage(`yaco schedule ${command} takes ${isWithoutRef ? "no name" : "one name"}`);
  }
  const ref = positionals[0]!;

  switch (command as Command) {
    case "list": {
      const list = await readList();
      return dual(json, list, () => renderList(list));
    }
    case "add":
      return report(json, "added", await addSchedule({
        name: ref, enabled: true, session: "new", provider: CLAUDE_IDENTITY.id, project: values.project ?? projectOfCwd(), ...changesOf(values),
      }));
    case "set": {
      const changes = changesOf(values);
      if (Object.keys(changes).length === 0) throw usage("nothing to change");
      return report(json, "changed", await changeSchedule(ref, changes));
    }
    case "rm": {
      const schedule = await removeSchedule(ref);
      return dual(json, { removed: true, schedule }, () => `removed schedule ${schedule.name}`);
    }
    case "run": {
      if (values.due !== undefined) return runAllDue(json, values.due, values.since);
      const schedule = findSchedule(await readSchedules(), ref);
      const { error } = await runSchedule(schedule.id, new Date());
      if (error !== undefined) throw new CliError(ErrCode.IO, `the session did not start: ${error}`);
      return report(json, "started", schedule);
    }
  }
}

async function runAllDue(json: boolean, due: string, since = due): Promise<Result<unknown>> {
  const now = new Date(due);
  // A run claims its minute, so a time that is far away would block the true ones.
  const delay = Date.now() - now.getTime();
  if (!(delay >= 0 && delay < DUE_LIMIT_MS)) throw usage("--due must be the present time");
  const lookedUntil = new Date(since);
  if (!(lookedUntil <= now)) throw usage("--since must be before --due");
  const errors = await runDue(lookedUntil, now);
  if (errors.length > 0) throw new CliError(ErrCode.IO, errors.join("; "));
  return dual(json, {}, () => "done");
}

function projectOfCwd(): string {
  const project = findProjectForCwd(process.cwd(), readProjects());
  if (!project) throw usage("the current directory is in no registered project; give --project");
  return project.name;
}

function changesOf(values: Values): Partial<ScheduleInput> {
  if (values.on && values.off) throw usage("--on and --off exclude each other");
  if (values.cron !== undefined && values.at !== undefined) throw usage("--cron and --at exclude each other");
  if (values.at !== undefined && !isDate(values.at)) throw new CliError(ErrCode.INVALID, '--at takes a date and a time, such as "2027-01-31 09:00"');
  const changes = {
    name: values.name,
    cron: values.cron ?? values.at,
    project: values.project,
    provider: values.provider,
    session: values.session,
    prompt: promptOf(values),
    enabled: values.on ? true : values.off ? false : undefined,
  };
  return Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined));
}

function promptOf({ prompt, file, stdin }: Values): string | undefined {
  if ([prompt, file, stdin].filter((source) => source !== undefined).length > 1) {
    throw usage("--prompt, --file and --stdin exclude each other");
  }
  if (stdin) return readFileSync(0, "utf-8");
  if (file === undefined) return prompt;
  try {
    return readFileSync(file, "utf-8");
  } catch (err) {
    throw new CliError(ErrCode.IO, `cannot read the prompt: ${(err as Error).message}`);
  }
}

async function readList() {
  const now = new Date();
  const [list, isServerRunning] = await Promise.all([readScheduleList(now, readStates), isSchedulerRunning(now)]);
  return { ...list, isServerRunning };
}

async function report(json: boolean, verb: string, changed: Schedule): Promise<Result<unknown>> {
  const now = new Date();
  const [schedule, isServerRunning] = await Promise.all([readScheduleView(changed, now, readStates), isSchedulerRunning(now)]);
  const data = { timeZone: localTimeZone(), isServerRunning, schedule };
  return dual(json, data, () => `${verb} ${renderSchedule(data)}`);
}
