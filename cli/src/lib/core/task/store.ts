/** Disk I/O for the tasks file.
 *
 *  Reading is asynchronous end to end — export eligibility rule 5, because
 *  `app/server` runs this loader inside its own event loop and the tree is
 *  input-sized. The walk and the file set are read through `fs/promises` in
 *  bounded chunks (see {@link mapChunked}); a synchronous recursive `readdir`
 *  here is what stalls every other queued request.
 *
 *  Writing stays synchronous: it is a bounded write on known paths, taken under
 *  the tasks-file lock, and it never leaves the CLI process. Each file is
 *  replaced in one step, because the readers take no lock.
 *
 *  Output format is byte-compatible with the Python implementation:
 *  `JSON.stringify(tasks, null, 2)` + trailing "\n", which matches Python's
 *  `json.dumps(tasks, indent=2, ensure_ascii=False) + "\n"`. Both runtimes
 *  preserve insertion order for string keys, so round-tripping through this
 *  module keeps the file diff-clean.
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import type { Dirent, Stats } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { CliError, ErrCode } from "../errors.ts";
import { TASKS_DIR } from "../paths/index.ts";
import { replaceFile } from "../replace-file.ts";
import { deriveMilestoneStates } from "./graph.ts";
import { DEFAULT_WORKSET, type Task, type TaskGraph } from "./model.ts";

/** Items read per await.
 *
 *  Swept over 2/4/8/16/32/64/128 against this repository's task tree and a
 *  ten-times copy of it, measuring the worst event-loop gap per call. Above 16
 *  starvation grows with width (3 ms at 8, 12 ms at 64 on the real tree);
 *  below 4 wall time grows without buying any. Wall time is flat within noise
 *  across 4-32, so anything in the 4-8 band is equivalent and 8 is one of them.
 *  -> See: `plan/all/cli-node-sdk/qa-task-read-cutover.md` for the table. */
const READ_CONCURRENCY = 8;

/** Map `items` through `fn`, `READ_CONCURRENCY` at a time, yielding to the
 *  event loop between chunks.
 *
 *  `allSettled` rather than `all`: with two failures in flight `Promise.all`
 *  surfaces whichever rejected first *in time*, so which error a caller sees
 *  would depend on disk scheduling. Rethrowing in item order instead reproduces
 *  the sequential loop's answer exactly — the first failing item wins, and the
 *  remaining chunks are never started. */
async function mapChunked<T, R>(items: T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += READ_CONCURRENCY) {
    const chunk = await Promise.allSettled(items.slice(i, i + READ_CONCURRENCY).map(fn));
    for (const settled of chunk) {
      if (settled.status === "rejected") throw settled.reason;
      out.push(settled.value);
    }
  }
  return out;
}

export async function loadTasks(path: string): Promise<TaskGraph> {
  let raw: string;
  try {
    raw = await readFile(path, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new CliError(
      ErrCode.IO,
      `failed to read tasks file ${path}: ${(err as Error).message}`,
    );
  }
  if (raw.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new CliError(
      ErrCode.INVALID,
      `tasks file ${path} is not valid JSON: ${(err as Error).message}`,
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CliError(
      ErrCode.INVALID,
      `tasks file ${path} must contain a JSON object`,
    );
  }
  return parsed as TaskGraph;
}

/** Write one task file. A file that already has this content is not touched. */
export function saveTasks(path: string, tasks: TaskGraph): void {
  const body = JSON.stringify(tasks, null, 2) + "\n";
  if (existsSync(path) && readFileSync(path, "utf-8") === body) return;
  mkdirSync(dirname(path), { recursive: true });
  replaceFile(path, body);
}

export interface TaskStore {
  tasksPath: string;
  defaultFile: string;
  files: string[];
  tasks: TaskGraph;
  sources: Map<string, string>;
}

export function defaultTaskFileFor(tasksPath: string): string {
  return basename(tasksPath).endsWith(".json")
    ? tasksPath
    : join(tasksPath, "tasks.json");
}

export function defaultTaskFileForId(tasksPath: string, id: string): string {
  return basename(tasksPath).endsWith(".json")
    ? tasksPath
    : join(tasksPath, id, "tasks.json");
}

/** Resolve the tasks path for a session whose `sessionPath` may be a worktree
 *  or a subdirectory rather than the project root.
 *
 *  Walks upward from `sessionPath` to the first ancestor that contains
 *  `.yaco/plan/tasks` and returns that tasks path. Returns null when there is
 *  none, so callers can skip best-effort task rewrites rather than throw. */
export function resolveTasksPathForSessionPath(sessionPath: string): string | null {
  let dir = resolve(sessionPath);
  const visited = new Set<string>();
  while (!visited.has(dir)) {
    visited.add(dir);
    const tasksPath = join(dir, TASKS_DIR);
    if (existsSync(tasksPath)) return tasksPath;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** Tasks normalized per merge turn.
 *
 *  Canonicalizing a record rebuilds its object, so a large graph is real CPU:
 *  ~6 microseconds each, which is 30 ms in one unbroken loop at ten times this
 *  repository's size — a stall of exactly the kind the chunked read exists to
 *  avoid, and one that a per-file split would not cover at all, since a task
 *  store is allowed to be a single `.json` file. Yielding every 500 keeps the
 *  turn near a millisecond while costing one macrotask per 500 tasks. */
const NORMALIZE_BATCH = 500;

/** Hand the event loop a turn. A macrotask, not `Promise.resolve()`: a
 *  microtask would drain into the same turn and yield nothing. */
const yieldToLoop = (): Promise<void> =>
  new Promise((resolve) => { setImmediate(resolve); });

export async function loadTaskStore(tasksPath: string): Promise<TaskStore> {
  const defaultFile = defaultTaskFileFor(tasksPath);
  const files = await discoverTaskFiles(tasksPath);
  const graphs = await mapChunked(files, loadTasks);
  // No prototype: `constructor` is an id like any other.
  const tasks: TaskGraph = Object.create(null);
  const sources = new Map<string, string>();

  // Ordered, and in this order: a duplicate is reported before the record that
  // collides with it is normalized. Normalizing ahead of the check would let a
  // malformed record later in the graph raise first and change which failure a
  // caller sees for the same tree.
  let sinceYield = 0;
  for (const [index, graph] of graphs.entries()) {
    const file = files[index]!;
    for (const [id, task] of Object.entries(graph)) {
      const existing = sources.get(id);
      if (existing) {
        throw new CliError(
          ErrCode.INVALID,
          `duplicate task id '${id}' in ${existing} and ${file}`,
        );
      }
      if (task === null || typeof task !== "object" || Array.isArray(task)) {
        throw new CliError(ErrCode.INVALID, `task '${id}' in ${file} must be a JSON object`);
      }
      if (!Array.isArray(task.depends ?? [])) {
        throw new CliError(ErrCode.INVALID, `'depends' of task '${id}' in ${file} must be a list`);
      }
      tasks[id] = normalizeLoadedTask(task);
      sources.set(id, file);
      if (++sinceYield >= NORMALIZE_BATCH) {
        sinceYield = 0;
        await yieldToLoop();
      }
    }
  }

  // A milestone's state is derived, not stored: the recorded value is a
  // projection of its children, and the whole graph has to be assembled before
  // it can be rebuilt (a milestone's children may live in other bundle files).
  deriveMilestoneStates(tasks);

  return { tasksPath, defaultFile, files, tasks, sources };
}

export function saveTaskStore(store: TaskStore): void {
  const files = new Set(store.files);
  for (const id of Object.keys(store.tasks)) {
    if (!store.sources.has(id)) store.sources.set(id, defaultTaskFileForId(store.tasksPath, id));
    files.add(store.sources.get(id)!);
  }

  for (const file of [...files].sort()) {
    const graph: TaskGraph = {};
    for (const [id, task] of Object.entries(store.tasks)) {
      if (store.sources.get(id) === file) graph[id] = task;
    }
    saveTasks(file, graph);
  }
}

export function sourceForTask(store: TaskStore, id: string): string {
  const source = store.sources.get(id);
  if (source) return source;
  const fallback = defaultTaskFileForId(store.tasksPath, id);
  store.sources.set(id, fallback);
  return fallback;
}

export function sourceForNewTask(store: TaskStore, id: string, parent: string | null): string {
  if (parent) {
    const parentSource = store.sources.get(parent);
    if (parentSource) {
      store.sources.set(id, parentSource);
      return parentSource;
    }
  }
  return sourceForTask(store, id);
}

/** The tasks path as one stat, or null when it is not there.
 *
 *  Absence is the only failure that means "no task graph yet"; a permission
 *  wall, a dead mount or a descriptor exhaustion is breakage, and reporting it
 *  as an empty graph would answer HTTP 200 with no tasks while the disk is on
 *  fire. */
async function statTasksPath(path: string): Promise<Stats | null> {
  try {
    return await stat(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new CliError(
      ErrCode.IO,
      `failed to inspect tasks path ${path}: ${(err as Error).message}`,
    );
  }
}

async function discoverTaskFiles(tasksPath: string): Promise<string[]> {
  const st = await statTasksPath(tasksPath);
  if (!st) return [];
  if (st.isFile()) return [tasksPath];
  if (!st.isDirectory()) {
    throw new CliError(ErrCode.INVALID, `tasks path ${tasksPath} must be a file or directory`);
  }
  const found: string[] = [];
  await walkTaskDir(tasksPath, found);
  return found.sort();
}

/** Depth-first over each directory's name-sorted entries.
 *
 *  Depth-first is not aesthetic: it fixes *which* unreadable directory a broken
 *  tree reports. A breadth-first walk would reach a shallow sibling before a
 *  deep first child and name that one instead, so the same tree would produce a
 *  different CLI error and a different HTTP failure body than it did before.
 *  The order files come out in does not matter — `discoverTaskFiles` sorts —
 *  but the order failures come out in is part of the contract.
 *
 *  Each `readdir` is an await, so the loop yields per directory; the expensive
 *  half, reading the file set, keeps its bounded concurrency in
 *  {@link loadTaskStore}. */
async function walkTaskDir(dir: string, found: string[]): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    throw new CliError(
      ErrCode.IO,
      `failed to read tasks directory ${dir}: ${(err as Error).message}`,
    );
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await walkTaskDir(path, found);
    else if (entry.isFile() && entry.name === "tasks.json") found.push(path);
  }
}

/** Upgrade legacy `agent?: string` to canonical `agents?: string[]`.
 *  An explicit `agents` array always wins — even when empty, so an intentional
 *  clear is honored rather than resurrected from a stale `agent`. Handles are
 *  trimmed, empties dropped, and duplicates collapsed while preserving order.
 *  Returns undefined when the result is empty. */
function normalizeTaskAgents(task: Record<string, unknown>): string[] | undefined {
  const legacy =
    typeof task.agent === "string" && task.agent.trim() ? [task.agent] : [];
  const source = Array.isArray(task.agents) ? task.agents : legacy;
  const agents = [...new Set(source.map((s) => String(s).trim()).filter(Boolean))];
  return agents.length > 0 ? agents : undefined;
}

/** Canonicalize a task read from disk: default the workset and the edges, and upgrade the
 *  legacy `agent` field to `agents` in place (so the field keeps its position
 *  and `agent` never reaches disk again). */
function normalizeLoadedTask(task: Task): Task {
  const agents = normalizeTaskAgents(task as Record<string, unknown>);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(task)) {
    if (key === "agent" || key === "agents") {
      if (agents && !("agents" in out)) out.agents = agents;
      continue;
    }
    out[key] = value;
  }
  if (agents && !("agents" in out)) out.agents = agents;
  if (!("workset" in out)) out.workset = DEFAULT_WORKSET;
  out.parent ??= null;
  out.depends ??= [];
  return out as Task;
}

/** Format an arbitrary value the same way the tasks file is serialized.
 *  Used by archive snapshots so the dump matches the Python output. */
export function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
}
