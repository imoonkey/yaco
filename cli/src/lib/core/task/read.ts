/** Runs in the event loop of `app/server`: the repo is an argument, the reads are asynchronous,
 * and each error becomes a `Result` here. -> See: `doc/main/cli/exports.md` */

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

export type TaskWorksetFilter = Workset | "all";

export interface TaskListInput {
  repoRoot: string;
  /** `active` when absent. */
  workset?: TaskWorksetFilter;
  state?: State;
}

export interface TaskListData {
  tasks: TaskGraph;
  tasksPath: string;
  /** The file for a new task. It is not written here. */
  tasksFile: string;
  /** For a project that still has the layout of yaco 0.1.0. */
  hint?: string;
}

export async function readTaskList(input: TaskListInput): Promise<Result<TaskListData>> {
  try {
    // A caller without types can send anything. An unknown filter must not look like an empty
    // graph, and `null` is not "absent".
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

/** For a project without `.yaco/plan` that has the layout of yaco 0.1.0: task files in
 * `plan/tasks`, or a `yaco.toml`. Else null. */
export async function oldLayoutHint(repoRoot: string): Promise<string | null> {
  if (existsSync(join(repoRoot, PLAN_DIR))) return null;
  if (existsSync(join(repoRoot, "yaco.toml"))) {
    return "yaco does not read yaco.toml any more. Move the plan folder that it names (else plan/) to .yaco/plan, with the tasks in .yaco/plan/tasks, then delete yaco.toml. For a private plan, run yaco plan init after the move.";
  }
  const plan = join(repoRoot, "plan");
  // An unreadable folder is no error: it is not the plan of this version.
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
