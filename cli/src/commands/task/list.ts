/** `yaco task list` — emit the current task graph.
 *
 *  Text mode prints a flat `id  state  title` table; --json mode returns
 *  the raw graph so consumers can render whatever shape they need.
 *
 *  The read itself is `core/task#readTaskList`, the same function `app/server`
 *  calls in process — this file is only the argv/render adapter over it.
 */

import { isErr, type Result } from "../../lib/core/result.ts";
import { dual } from "../../lib/core/render.ts";
import {
  DEFAULT_WORKSET,
  readTaskList,
  type State,
  type TaskGraph,
  type TaskWorksetFilter,
} from "../../lib/core/task/index.ts";
import { resolveRepoRoot } from "./paths.ts";

interface ListOpts {
  json: boolean;
  repo?: string | boolean;
  workset?: TaskWorksetFilter;
  state?: State;
  grep?: string;
}

export async function runList(opts: ListOpts): Promise<Result<unknown>> {
  const result = await readTaskList({
    repoRoot: resolveRepoRoot(opts.repo),
    workset: opts.workset,
    state: opts.state,
  });
  if (isErr(result)) return result;

  const { tasksPath, hint } = result.value;
  const tasks = opts.grep === undefined ? result.value.tasks : withText(result.value.tasks, opts.grep);
  const workset = opts.workset ?? DEFAULT_WORKSET;
  const inWorkset = opts.state ? `${opts.state} tasks in ${workset} workset` : `${workset} tasks`;
  const wanted = opts.grep === undefined ? inWorkset : `${inWorkset} with ${JSON.stringify(opts.grep)}`;
  return dual(
    opts.json,
    { ...result.value, tasks },
    () => renderText(tasks) || `(no ${wanted} in ${tasksPath})\n${hint ? `${hint}\n` : ""}`,
  );
}

/** Upper and lower case are the same, and so is each white space. */
const plain = (text = ""): string => text.replace(/\s+/g, " ").toLowerCase();

const withText = (tasks: TaskGraph, text: string): TaskGraph =>
  Object.fromEntries(Object.entries(tasks).filter(([, { title, description }]) =>
    [title, description].some((field) => plain(field).includes(plain(text)))));

/** Empty when there are no tasks. */
function renderText(tasks: TaskGraph): string {
  const ids = Object.keys(tasks);
  const widest = ids.reduce((m, id) => Math.max(m, id.length), 0);
  return ids.map((id) => {
    const t = tasks[id]!;
    return `${id.padEnd(widest)}  ${t.state.padEnd(9)}  ${t.title ?? ""}\n`;
  }).join("");
}
