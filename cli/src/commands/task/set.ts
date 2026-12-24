/** `yaco task set <id> --data | --stdin | --file` — create or update a task.
 *
 *    1. validate types of incoming JSON
 *    2. for a leaf that enters `done`, run the exit gate
 *    3. acquire the file lock
 *    4. read tasks, capture old state
 *    5. merge (existing) or build (new), respecting created/updated semantics
 *    6. enforce leaf acceptCriteria, then refs / state / cycles / derivation
 *    7. save
 *    8. emit advisory if the worktree slug crosses repos
 */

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

  // The gate can run for minutes, so it runs before the lock, on a first
  // application of the payload that nobody saves. The second one, under the lock,
  // is on a new read.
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

/** Load the graph and apply the payload to it in memory, with every check except
 *  the gate. It saves nothing. */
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
  // Snapshot every task's state BEFORE the whole mutation so stateEnteredAt
  // can be stamped on the edited task AND any re-derived milestone (R5).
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
  // Stamp stateEnteredAt for every task whose state changed across the whole
  // mutation — the edited task and any milestone the derivation moved (R5).
  for (const [tid, t] of Object.entries(tasks)) {
    if (t.state !== beforeStates.get(tid)) {
      t.stateEnteredAt = now;
      // Same invariant as applyBlockReason, for the state changes that
      // payload never named: a blocked leaf that just gained a child is a
      // milestone now, and the derivation above rolled it off `blocked`.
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

/** Read a user-supplied --file path. A missing path is a usage bug
 *  (exit 2); other read errors (permission, IO) surface as IO (exit 1). */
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

/** Keep `blockReason` present only where it means something: alongside
 *  `state: "blocked"`. The same invariant `setStatus` keeps for agent sessions
 *  (`lib/core/agent/model.ts`), for the same field and the same reason.
 *
 *  Enforced on the write rather than refused at it, so unblocking a task stays
 *  ONE write: `{"state":"ready"}` cannot leave the old reason behind, and no
 *  caller has to remember a second call. Rejecting the pair instead would make
 *  every caller that forgets — `app/server`'s task routes, a skill, a human —
 *  produce exactly the contradiction this guards against.
 *
 *  A reason the caller named in *this* payload is different: dropping that
 *  would be a silent failure, so a blockReason written onto a task that is not
 *  becoming blocked is an error. `null` is the explicit clear. Only a value
 *  nobody mentioned in this write is dropped quietly. */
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

/** Current UTC as `YYYY-MM-DDTHH:MM:SSZ`, with no fractional seconds. */
function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Set-done gate guard (T3): only an explicit leaf→done transition is gated.
 *   - `tasks[id].state === "done"` is always the explicit result of the payload —
 *     the derivation only rewrites tasks that have children, never a leaf — so a
 *     milestone reaching `done` is a different id this never sees (and
 *     validateState already forbids setting a milestone's state directly).
 *   - `oldState !== "done"` skips an idempotent re-set of an already-done leaf,
 *     so editing a finished task doesn't re-run a multi-minute gate. */
function needsGate(tasks: TaskGraph, id: string, oldState: State | undefined): boolean {
  return tasks[id]?.state === "done" && oldState !== "done" && !hasChildren(tasks, id);
}

/** Refuse when the repo's exit gate is red or the session's worktree is dirty.
 *  Returns the commit that passed, or null when the gate is dormant.
 *
 *  Gates `process.cwd()` (the session's tree, like `yaco gate`). Dormant when
 *  the worktree has no `scripts/gate.sh` — gating is opt-in (see findGateScript),
 *  so non-adopting projects keep marking leaves done.
 *
 *  Under `--json` we DISCARD gate.sh's stderr (`stderr:"ignore"`): a red gate
 *  must leave the task-set process's stderr as exactly the one-line
 *  `{ok:false,error}` envelope (app/server reads the whole stderr and JSON.parses
 *  it). In text mode we stream it so a human watches verify progress live. */
function assertGateGreen(id: string, json: boolean): string | null {
  const cwd = process.cwd();
  if (!findGateScript(cwd)) return null; // project hasn't adopted the gate → dormant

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

/** Advisory: if multiple tasks share a worktree slug but their scope
 *  globs resolve to different repo sets, surface a heads-up. */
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

/** Pick the repo hint from a scope glob. Repo-relative entries collapse
 *  to ".", absolute/`~/` entries reduce to their leading 3 segments. */
function scopeRepo(entry: string): string {
  if (!(entry.startsWith("~/") || entry.startsWith("/"))) return ".";
  const prefix = entry.split("*")[0]!.replace(/\/+$/g, "");
  const parts = prefix.split("/");
  if (parts[0] === "~" && parts.length >= 3) {
    return parts.slice(0, 3).join("/");
  }
  return parts.length >= 3 ? parts.slice(0, 3).join("/") : prefix;
}
