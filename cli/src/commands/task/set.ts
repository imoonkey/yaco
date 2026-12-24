import { readFileSync } from "node:fs";

import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { type Result } from "../../lib/core/result.ts";
import { dual } from "../../lib/core/render.ts";
import { findGateScript, headSha, runGate } from "../../lib/core/gate/index.ts";
import {
  checkCycles,
  hasChildren,
  isAcceptCriteriaBlank,
  loadTaskStore,
  deriveMilestoneStates,
  sourceForNewTask,
  sourceForTask,
  validateRefs,
  validateState,
  validateTypes,
  type State,
  type Task,
  type TaskGraph,
  type TaskStore,
} from "../../lib/core/task/index.ts";
import { withLock } from "../../lib/core/task/lock.ts";
import { saveTaskStore } from "../../lib/core/task/store.ts";
import { taskLockTimeoutMs } from "./lock-timeout.ts";
import { resolveTaskPaths } from "./paths.ts";

/** A new top-level task gets a folder with this name, and the id is a URL segment. */
const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

interface SetOpts {
  json: boolean;
  data?: string;
  stdin?: boolean;
  file?: string;
  repo?: string | boolean;
}

export async function runSet(id: string, opts: SetOpts): Promise<Result<unknown>> {
  const data = parsePayload(opts);
  if ("agents" in data) {
    throw new CliError(
      ErrCode.INVALID,
      "task set cannot write 'agents'; use `yaco task attach|detach <id> <handle>`",
    );
  }
  validateTypes(data);

  const paths = resolveTaskPaths(opts.repo);

  // The gate can run for minutes, so it runs before the lock, on a first application of the payload
  // that nobody saves. The second one, under the lock, is on a new read.
  const preview = data["state"] === "done" ? await applySet(paths.tasksPath, id, data) : null;
  const gatedSha =
    preview && needsGate(preview.store.tasks, id, preview.oldState) ? assertGateGreen(id, opts.json) : null;

  const { action, task, tasksFile, warnings } = await withLock(
    paths.tasksPath,
    async () => {
      const { store, oldState, action } = await applySet(paths.tasksPath, id, data);
      if (preview && preview.oldState !== oldState) {
        throw new CliError(
          ErrCode.CONFLICT,
          `the state of task '${id}' changed from '${preview.oldState}' to '${oldState}' during the write; try again`,
        );
      }
      if (gatedSha !== null && headSha(process.cwd()) !== gatedSha) {
        throw new CliError(
          ErrCode.CONFLICT,
          `HEAD moved from ${gatedSha.slice(0, 7)} while the gate ran; try again to gate the new commit`,
        );
      }
      const tasks = store.tasks;
      const tasksFile = sourceForTask(store, id);
      saveTaskStore(store);

      const wt = tasks[id]!.worktree;
      const warning = wt ? checkWorktreeScope(tasks, wt) : null;
      return { action, task: tasks[id]!, tasksFile, warnings: warning ? [warning] : [] };
    },
    { command: `yaco task set ${id}`, timeoutMs: taskLockTimeoutMs() },
  );

  if (!opts.json) {
    for (const w of warnings) process.stderr.write(`warning: ${w}\n`);
  }

  return dual(
    opts.json,
    {
      id,
      action,
      task,
      warnings,
      tasksFile,
      tasksPath: paths.tasksPath,
    },
    () => `${action === "create" ? "created" : "updated"} task '${id}' (${tasksFile})\n`,
  );
}

/** Every check except the gate. It saves nothing. */
async function applySet(
  tasksPath: string,
  id: string,
  data: Record<string, unknown>,
): Promise<{ store: TaskStore; oldState: State | undefined; action: "create" | "update" }> {
  const store = await loadTaskStore(tasksPath);
  const tasks = store.tasks;
  const now = nowIso();
  const existed = id in tasks;
  const oldState: State | undefined = tasks[id]?.state;
  // Of all tasks and before each change, because a milestone can change too.
  const beforeStates = new Map<string, State | undefined>();
  for (const [tid, t] of Object.entries(tasks)) beforeStates.set(tid, t.state);

  if (existed) {
    const { created: _, ...changes } = data;
    Object.assign(tasks[id]!, changes);
  } else {
    if (!TASK_ID_RE.test(id)) {
      throw new CliError(
        ErrCode.INVALID,
        `invalid task id '${id}' — use letters, digits, '.', '_' and '-', with a letter or digit first`,
      );
    }
    const missing = ["title", "description"].filter((k) => !(k in data));
    if (missing.length > 0) {
      throw new CliError(
        ErrCode.INVALID,
        `new task requires: ${missing.sort().join(", ")}`,
      );
    }
    const seed: Task = { parent: null, depends: [], state: "ready", workset: "active" };
    tasks[id] = Object.assign(seed, data) as Task;
    tasks[id]!.created = now;
    sourceForNewTask(store, id, tasks[id]!.parent);
  }

  if ("worktree" in data && data["worktree"] === null) {
    delete tasks[id]!.worktree;
  }
  applyBlockReason(tasks[id]!, id, data["blockReason"]);
  tasks[id]!.updated = now;

  if (!hasChildren(tasks, id) && isAcceptCriteriaBlank(tasks[id]!.acceptCriteria)) {
    throw new CliError(ErrCode.INVALID, "leaf task requires non-empty acceptCriteria");
  }
  validateRefs(tasks, id, tasks[id]!);
  validateState(tasks, id, oldState, tasks[id]!.state as string);
  checkCycles(tasks);
  deriveMilestoneStates(tasks);
  // The task itself, and each milestone that it moved.
  for (const [tid, t] of Object.entries(tasks)) {
    if (t.state !== beforeStates.get(tid)) {
      t.stateEnteredAt = now;
      // As in `applyBlockReason`: a blocked leaf that got a child is a milestone now, and no more
      // `blocked`.
      if (t.state !== "blocked") delete t.blockReason;
    }
  }
  return { store, oldState, action: existed ? "update" : "create" };
}

function parsePayload(opts: SetOpts): Record<string, unknown> {
  const present = [opts.data !== undefined, opts.stdin === true, opts.file !== undefined].filter(
    Boolean,
  ).length;
  if (present === 0) {
    throw new CliError(
      ErrCode.USAGE,
      "yaco task set requires one of --data, --stdin, or --file",
    );
  }
  if (present > 1) {
    throw new CliError(
      ErrCode.USAGE,
      "yaco task set: --data, --stdin, and --file are mutually exclusive",
    );
  }
  let raw: string;
  if (opts.data !== undefined) raw = opts.data;
  else if (opts.stdin === true) raw = readFileSync(0, "utf-8");
  else raw = readPayloadFile(opts.file!);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new CliError(ErrCode.USAGE, `invalid JSON: ${(e as Error).message}`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CliError(ErrCode.USAGE, "task payload must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

/** A path that does not exist is a USAGE error; each other failure is IO. */
function readPayloadFile(path: string): string {
  try {
    return readFileSync(path, "utf-8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new CliError(ErrCode.USAGE, `--file: cannot read ${path} (no such file)`);
    }
    throw new CliError(
      ErrCode.IO,
      `--file: cannot read ${path}: ${(e as Error).message}`,
    );
  }
}

/** `blockReason` exists only with `blocked`, so an old one goes with the state, and
 * `{"state":"ready"}` is sufficient. One that this payload names is an error, because a silent
 * drop would hide the mistake; `null` clears it. */
function applyBlockReason(task: Task, id: string, asked: unknown): void {
  if (task.state !== "blocked") {
    if (asked !== undefined && asked !== null) {
      throw new CliError(
        ErrCode.INVALID,
        `blockReason requires state 'blocked', but '${id}' is '${task.state}' — ` +
          `set both in one write, or drop blockReason to leave it unblocked`,
      );
    }
    delete task.blockReason;
    return;
  }
  if (asked === null) delete task.blockReason;
}

/** `YYYY-MM-DDTHH:MM:SSZ`, without fractions. */
function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Only when a payload makes a leaf `done`. A milestone gets `done` from its children, and a leaf
 * that is `done` already must not run a gate of minutes again. */
function needsGate(tasks: TaskGraph, id: string, oldState: State | undefined): boolean {
  return tasks[id]?.state === "done" && oldState !== "done" && !hasChildren(tasks, id);
}

/** Checks the current folder, as `yaco gate` does. Gives the commit that passed, or null in a
 * repo without `scripts/gate.sh`. With `--json` the output of the gate is dropped: `app/server`
 * parses all of stderr as one envelope. */
function assertGateGreen(id: string, json: boolean): string | null {
  const cwd = process.cwd();
  if (!findGateScript(cwd)) return null;

  const { data } = runGate(cwd, { stderr: json ? "ignore" : "inherit" });
  const failed = (Object.keys(data.checks) as (keyof typeof data.checks)[]).filter(
    (name) => data.checks[name] === "fail",
  );
  if (failed.length === 0 && !data.dirty) return data.sha;

  const gaps: string[] = [];
  if (failed.length > 0) gaps.push(`failing checks: ${failed.join(", ")}`);
  if (data.dirty) gaps.push("worktree has uncommitted changes — commit them first");
  throw new CliError(
    ErrCode.INVALID,
    `refusing to mark leaf '${id}' done — gate is red:\n` +
      gaps.map((g) => `  - ${g}`).join("\n") +
      "\nrun `yaco gate` to inspect; resolve the gaps, then retry.",
  );
}

/** Only a warning: one worktree cannot hold the scopes of two repos. */
function checkWorktreeScope(tasks: TaskGraph, wt: string): string | null {
  const scoped = Object.entries(tasks)
    .filter(([, v]) => v.worktree === wt && Array.isArray(v.scope) && v.scope.length > 0)
    .map(([k, v]) => [k, v.scope as string[]] as const);
  if (scoped.length < 2) return null;
  const repoSets = scoped.map(([k, sc]) => [k, new Set(sc.map(scopeRepo))] as const);
  const ref = repoSets[0]![1];
  for (const [, rs] of repoSets) {
    if (rs.size !== ref.size || [...rs].some((r) => !ref.has(r))) {
      return `tasks sharing worktree '${wt}' have scope in different repo sets`;
    }
  }
  return null;
}

/** "." for a path in the repo, else the first three parts. */
function scopeRepo(entry: string): string {
  if (!(entry.startsWith("~/") || entry.startsWith("/"))) return ".";
  const prefix = entry.split("*")[0]!.replace(/\/+$/g, "");
  const parts = prefix.split("/");
  if (parts[0] === "~" && parts.length >= 3) {
    return parts.slice(0, 3).join("/");
  }
  return parts.length >= 3 ? parts.slice(0, 3).join("/") : prefix;
}
