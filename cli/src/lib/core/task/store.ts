/** Reads are asynchronous and in chunks, because the server runs them in its event loop. Each
 * file is replaced in one step, because the readers take no lock. -> See: doc/main/cli/task.md */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import type { Dirent, Stats } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { CliError, ErrCode } from "../errors.ts";
import { keepLastGood } from "../last-good.ts";
import { TASKS_DIR } from "../paths/index.ts";
import { lastGoodHint } from "../paths/last-good.ts";
import { replaceFile } from "../replace-file.ts";
import { deriveMilestoneStates } from "./graph.ts";
import { DEFAULT_WORKSET, type Task, type TaskGraph } from "./model.ts";

/** Measured: above 16 the event loop starves, below 4 the read gets slower. */
const READ_CONCURRENCY = 8;

/** Not `Promise.all`: with two failures, the timing of the disk would then decide which error a
 * caller sees. */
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
  const raw = await readTasksFile(path);
  return raw === null ? {} : parseTasks(path, raw);
}

/** Null when there is no file. */
async function readTasksFile(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new CliError(
      ErrCode.IO,
      `failed to read tasks file ${path}: ${(err as Error).message}`,
    );
  }
}

function parseTasks(path: string, raw: string): TaskGraph {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new CliError(
      ErrCode.INVALID,
      `tasks file ${path} is not valid JSON: ${(err as Error).message}${lastGoodHint(path)}`,
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CliError(
      ErrCode.INVALID,
      `tasks file ${path} must contain a JSON object${lastGoodHint(path)}`,
    );
  }
  return parsed as TaskGraph;
}

const bodyOf = (tasks: TaskGraph): string => JSON.stringify(tasks, null, 2) + "\n";

export function saveTasks(path: string, tasks: TaskGraph): void {
  const body = bodyOf(tasks);
  const old = existsSync(path) ? readFileSync(path, "utf-8") : null;
  if (old === body) return;
  if (old === null) mkdirSync(dirname(path), { recursive: true });
  else {
    parseTasks(path, old); // It can have changed since the read. Never write over a damaged one.
    keepLastGood(path, old);
  }
  replaceFile(path, body);
}

export interface TaskStore {
  tasksPath: string;
  defaultFile: string;
  files: string[];
  tasks: TaskGraph;
  sources: Map<string, string>;
  /** Each file as it was read. */
  texts: Map<string, string>;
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

/** About 6 microseconds per task: without a yield, a large graph blocks the event loop for 30 ms. */
const NORMALIZE_BATCH = 500;

/** A microtask, such as `Promise.resolve()`, would not yield. */
const yieldToLoop = (): Promise<void> =>
  new Promise((resolve) => { setImmediate(resolve); });

export async function loadTaskStore(tasksPath: string): Promise<TaskStore> {
  const defaultFile = defaultTaskFileFor(tasksPath);
  const files = await discoverTaskFiles(tasksPath);
  const texts = new Map<string, string>();
  const graphs = await mapChunked(files, async (file) => {
    const text = await readTasksFile(file);
    if (text === null) return {};
    texts.set(file, text);
    return parseTasks(file, text);
  });
  // No prototype: `constructor` is an id like any other.
  const tasks: TaskGraph = Object.create(null);
  const sources = new Map<string, string>();

  // The check for a duplicate comes before the normalization, so that the same tree always gives
  // the same error.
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
        throw new CliError(ErrCode.INVALID, `task '${id}' in ${file} must be a JSON object${lastGoodHint(file)}`);
      }
      if (!Array.isArray(task.depends ?? [])) {
        throw new CliError(ErrCode.INVALID, `'depends' of task '${id}' in ${file} must be a list${lastGoodHint(file)}`);
      }
      tasks[id] = normalizeLoadedTask(task);
      sources.set(id, file);
      if (++sinceYield >= NORMALIZE_BATCH) {
        sinceYield = 0;
        await yieldToLoop();
      }
    }
  }

  deriveMilestoneStates(tasks);

  return { tasksPath, defaultFile, files, tasks, sources, texts };
}

/** Only the files that the caller changed: git or an editor can have written another one since
 * the read. */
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
    if (bodyOf(graph) !== bodyAtRead(store, file)) saveTasks(file, graph);
  }
}

function bodyAtRead({ texts }: TaskStore, file: string): string | null {
  const text = texts.get(file);
  if (text === undefined) return null;
  const tasks = Object.entries(parseTasks(file, text)).map(([id, task]) => [id, normalizeLoadedTask(task)]);
  return bodyOf(Object.fromEntries(tasks));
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

/** Only a missing path means "no task graph". A permission or disk error must not look like an
 * empty one. */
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

export async function discoverTaskFiles(tasksPath: string): Promise<string[]> {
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
  // Not `localeCompare`: its first call in a process loads the locale data, 10 ms or more.
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await walkTaskDir(path, found);
    else if (entry.isFile() && entry.name === "tasks.json") found.push(path);
  }
}

function normalizeTaskAgents(task: Record<string, unknown>): string[] | undefined {
  const legacy =
    typeof task.agent === "string" && task.agent.trim() ? [task.agent] : [];
  const source = Array.isArray(task.agents) ? task.agents : legacy;
  const agents = [...new Set(source.map((s) => String(s).trim()).filter(Boolean))];
  return agents.length > 0 ? agents : undefined;
}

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
