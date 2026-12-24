/** Each change of `task.agents` goes through here and adds or removes one handle under the lock:
 * a `yaco task set` of the whole list can drop a handle that another process just added. -> See:
 * `doc/main/cli/task.md` */

import { CliError, ErrCode } from "../errors.ts";
import { AGENT_HANDLE_RE, type Task } from "./model.ts";
import { withLock } from "./lock.ts";
import { loadTaskStore, loadTasks, saveTasks, sourceForTask } from "./store.ts";

export type TaskAgentLinkOp = "attach" | "detach";

export interface TaskAgentLinkMutation {
  /** Absolute; a file or a folder. */
  tasksPath: string;
  taskId: string;
  sessionHandle: string;
  op: TaskAgentLinkOp;
  /** An argument, because an exported module must not read the environment. The default is
   * `DEFAULT_TASK_LOCK_TIMEOUT_MS`. */
  timeoutMs?: number;
}

export interface TaskAgentLinkResult {
  taskId: string;
  agents: string[];
}

export function applyAgentLink(
  current: readonly string[] | undefined,
  handle: string,
  op: TaskAgentLinkOp,
): string[] {
  const list = current ?? [];
  if (op === "attach") {
    return list.includes(handle) ? [...list] : [...list, handle];
  }
  return list.filter((h) => h !== handle);
}

/** Changes only the raw record of this task in its own file. A save of the whole store would also
 * write the defaults that the load added to other tasks. */
export async function mutateTaskAgentLink(
  m: TaskAgentLinkMutation,
): Promise<TaskAgentLinkResult> {
  const handle = m.sessionHandle.trim();
  if (!handle || !AGENT_HANDLE_RE.test(handle)) {
    throw new CliError(
      ErrCode.INVALID,
      `session handle must match /^[a-zA-Z0-9_-]+$/ (got '${m.sessionHandle}')`,
    );
  }

  return withLock(
    m.tasksPath,
    async () => {
      // Only to find the file and the handles: it is not saved.
      const store = await loadTaskStore(m.tasksPath);
      const task = store.tasks[m.taskId];
      if (!task) {
        throw new CliError(ErrCode.NOT_FOUND, `task '${m.taskId}' not found`);
      }
      const next = applyAgentLink(task.agents, handle, m.op);

      const file = sourceForTask(store, m.taskId);
      const graph = await loadTasks(file);
      const raw = graph[m.taskId] as Task & { agent?: unknown };
      delete raw.agent; // upgrade the target task's own legacy field, if any.
      if (next.length > 0) raw.agents = next;
      else delete raw.agents;
      saveTasks(file, graph);
      return { taskId: m.taskId, agents: next };
    },
    { command: `yaco task ${m.op} ${m.taskId}`, timeoutMs: m.timeoutMs },
  );
}

/** Keeps the order, and drops the handle when `newHandle` was there already. Changes the raw
 * records only, as `mutateTaskAgentLink`. */
export async function rewriteTaskAgentHandle(
  tasksPath: string,
  oldHandle: string,
  newHandle: string,
  timeoutMs?: number,
): Promise<{ tasks: string[] }> {
  return withLock(
    tasksPath,
    async () => {
      const store = await loadTaskStore(tasksPath);
      const affected: { id: string; next: string[] }[] = [];
      for (const [id, task] of Object.entries(store.tasks)) {
        if (!task.agents?.includes(oldHandle)) continue;
        const next = [
          ...new Set(task.agents.map((h) => (h === oldHandle ? newHandle : h))),
        ];
        affected.push({ id, next });
      }
      if (affected.length === 0) return { tasks: [] };

      const byFile = new Map<string, { id: string; next: string[] }[]>();
      for (const a of affected) {
        const file = sourceForTask(store, a.id);
        (byFile.get(file) ?? byFile.set(file, []).get(file)!).push(a);
      }
      for (const [file, items] of byFile) {
        const graph = await loadTasks(file);
        for (const { id, next } of items) {
          const raw = graph[id] as Task & { agent?: unknown };
          delete raw.agent;
          raw.agents = next;
        }
        saveTasks(file, graph);
      }
      return { tasks: affected.map((a) => a.id) };
    },
    { command: `yaco agent rename ${oldHandle} ${newHandle}`, timeoutMs },
  );
}
