/** The composed task-list read — the shared implementation behind both
 *  `yaco task list` and the app's `GET /api/tasks/:project`.
 *
 *  This is the read half of the CLI running inside `app/server`'s event loop,
 *  so it is written to the export eligibility rules: the repo root is an
 *  explicit argument (no `process.cwd()`, no ambient environment), the walk is
 *  asynchronous and bounded, and failure comes back as `Result` rather than a
 *  thrown exception the app would acquire at the moment its subprocess boundary
 *  disappeared.
 *
 *  The low-level loaders below it still throw `CliError`; this is the one place
 *  that catches, so there is exactly one normalization point per call.
 */

import { existsSync, lstatSync } from "node:fs";
import { join, resolve } from "node:path";

import { CliError, ErrCode, toErr } from "../errors.ts";
import { ok, type Result } from "../result.ts";
import { PLAN_DIR, TASKS_DIR } from "../paths/index.ts";
import {
  DEFAULT_WORKSET,
  STATES,
  WORKSETS,
  isState,
  isWorkset,
  type State,
  type TaskGraph,
  type Workset,
} from "./model.ts";
import { discoverTaskFiles, loadTaskStore } from "./store.ts";

/** A workset filter, or `all` for every workset at once. */
export type TaskWorksetFilter = Workset | "all";

export interface TaskListInput {
  /** Project root. The task tree is `<repoRoot>/.yaco/plan/tasks`. */
  repoRoot: string;
  /** Defaults to the `active` workset, as `yaco task list` does. */
  workset?: TaskWorksetFilter;
  /** Optional second dimension, composing with `workset`. */
  state?: State;
}

export interface TaskListData {
  tasks: TaskGraph;
  /** Absolute path of the task tree (file or directory) that was read. */
  tasksPath: string;
  /** The file a new task would be written to — reported, never written here. */
  tasksFile: string;
  /** How to move the tasks of a project that still has the layout of yaco 0.1.0. */
  hint?: string;
}

export async function readTaskList(input: TaskListInput): Promise<Result<TaskListData>> {
  try {
    // A published entry point is a runtime interface, not only a typed one.
    // An unrecognized filter must not read as "the graph is empty" — and
    // `?? DEFAULT_WORKSET` would have let `null` mean "omitted", which is a
    // caller's mistake reinterpreted as a default.
    const workset = input.workset === undefined ? DEFAULT_WORKSET : input.workset;
    if (workset !== "all" && !isWorkset(workset)) {
      throw new CliError(
        ErrCode.USAGE,
        `workset must be one of: ${WORKSETS.join(", ")}, all`,
      );
    }
    if (input.state !== undefined && !isState(input.state)) {
      throw new CliError(ErrCode.USAGE, `state must be one of: ${STATES.join(", ")}`);
    }

    const tasksPath = resolve(input.repoRoot, TASKS_DIR);
    const store = await loadTaskStore(tasksPath);
    const hint = store.files.length === 0 ? await oldLayoutHint(input.repoRoot) : null;
    return ok({
      tasks: filterTasks(store.tasks, workset, input.state),
      tasksPath,
      tasksFile: store.defaultFile,
      ...(hint && { hint }),
    });
  } catch (e) {
    return toErr(e);
  }
}

/** How to move the plan of a project that has no `.yaco/plan` and still has the layout of
 *  yaco 0.1.0: task files in `plan/tasks`, or a `yaco.toml`. Else null. */
export async function oldLayoutHint(repoRoot: string): Promise<string | null> {
  if (existsSync(join(repoRoot, PLAN_DIR))) return null;
  if (existsSync(join(repoRoot, "yaco.toml"))) {
    return "yaco does not read yaco.toml any more. Move the plan folder that it names (else plan/) to .yaco/plan, with the tasks in .yaco/plan/tasks, then delete yaco.toml. For a private plan, run yaco plan init after the move.";
  }
  const plan = join(repoRoot, "plan");
  // A folder that is not readable is no reason to fail: it is not the plan of this version.
  const files = await discoverTaskFiles(join(plan, "tasks")).catch(() => []);
  if (files.length === 0) return null;
  const found = "The tasks are in plan/, which yaco does not read any more.";
  if (lstatSync(plan).isSymbolicLink()) return `${found} plan is a link: make .yaco/plan a link to the same folder.`;
  return `${found} In the project folder, move a plan that is in git with: mkdir -p .yaco && git mv plan .yaco/plan - and a private one with: mkdir -p .yaco && mv plan .yaco/plan && yaco plan init`;
}

function filterTasks(
  tasks: TaskGraph,
  workset: TaskWorksetFilter,
  state: State | undefined,
): TaskGraph {
  if (workset === "all" && state === undefined) return tasks;
  return Object.fromEntries(
    Object.entries(tasks).filter(([, task]) => {
      const inWorkset = workset === "all" || (task.workset ?? DEFAULT_WORKSET) === workset;
      return inWorkset && (state === undefined || task.state === state);
    }),
  );
}
