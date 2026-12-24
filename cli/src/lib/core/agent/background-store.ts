/** The writer of the background work: which tasks the hooks of Claude have named. Call it
 *  under the state lock of the session. The reader is `background.ts`. */

import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { backgroundPath, type BackgroundFile, type BackgroundKind, type BackgroundTask } from "./background.ts";
import { runningToolsDir } from "./live.ts";
import type { HookEvent, SessionState } from "./model.ts";

/** The part of a hook payload that tells of background work. All of it is external input. */
export interface BackgroundEvent {
  /** SessionStart: `startup`, `resume`, `clear` or `compact`. */
  source?: string;
  agent_id?: string;
  tool_name?: string;
  tool_response?: unknown;
  /** Stop: all that runs. */
  background_tasks?: unknown;
}

/** The log of a hook event, and its size when the event came. */
export interface LogPosition {
  logId: string;
  size: number;
}

export function logPosition(transcriptPath: string): LogPosition {
  return { logId: basename(transcriptPath, ".jsonl"), size: statSync(transcriptPath, { throwIfNoEntry: false })?.size ?? 0 };
}

/** The types of a `Stop` payload that are counted. */
const KINDS = new Map<unknown, BackgroundKind>([["shell", "shell"], ["monitor", "monitor"], ["subagent", "agent"]]);

/** Agents that ended and can wake up. A session with more forgets the oldest. */
const MAX_ENDED = 50;

const isId = (id: unknown): id is string => typeof id === "string" && id !== "";

function startedTask(tool: string | undefined, response: Record<string, unknown>): Omit<BackgroundTask, "since"> | null {
  const task = (id: unknown, kind: BackgroundKind) => (isId(id) ? { id, kind } : null);
  switch (tool) {
    case "Bash":
      return task(response.backgroundTaskId, "shell");
    case "Monitor":
      return task(response.taskId, "monitor");
    case "Agent":
      return response.isAsync === true ? task(response.agentId, "agent") : null;
    case "SendMessage":
      return task(response.resumedAgentId, "agent");
    default:
      return null;
  }
}

const setTask = (tasks: BackgroundTask[], task: BackgroundTask): BackgroundTask[] =>
  [...tasks.filter(({ id }) => id !== task.id), task];

/** All that runs, as a `Stop` tells it. What began after the `Stop` stays, and so do the
 *  agents that it does not name. */
function replaceTasks(held: BackgroundTask[], payload: unknown[], size: number): BackgroundTask[] {
  const running = payload.flatMap((entry): BackgroundTask[] => {
    const { id, type } = (entry ?? {}) as { id?: unknown; type?: unknown };
    const kind = KINDS.get(type);
    return kind && isId(id) ? [{ id, kind, since: size }] : [];
  });
  const others = held.filter(({ id }) => !running.some((task) => task.id === id));
  const newer = others.filter(({ since }) => since !== null && since > size);
  const ended = others.filter((task) => task.kind === "agent" && !newer.includes(task));
  return [...ended.slice(-MAX_ENDED).map((task) => ({ ...task, since: null })), ...running, ...newer];
}

/** The list after an event, or null when it says nothing new. */
function nextTasks(held: BackgroundTask[] | null, event: HookEvent, input: BackgroundEvent, size: number): BackgroundTask[] | null {
  if ((event === "Stop" || event === "StopFailure") && Array.isArray(input.background_tasks)) {
    return replaceTasks(held ?? [], input.background_tasks, size);
  }
  if (!held) return null;
  if (event === "PreToolUse") {
    // An agent that waited for its own shell wakes up, and no tool of the parent tells it.
    const agent = held.find(({ id, kind }) => kind === "agent" && id === input.agent_id);
    return agent ? setTask(held, { ...agent, since: size }) : null;
  }
  if (event !== "PostToolUse") return null;
  const response = (input.tool_response ?? {}) as Record<string, unknown>;
  const started = startedTask(input.tool_name, response);
  if (started) return setTask(held, { ...started, since: size });
  if (input.tool_name !== "TaskStop") return null;
  return held.flatMap((task) => (task.id !== response.task_id ? [task] : task.kind === "agent" ? [{ ...task, since: null }] : []));
}

function readHeld({ handle, createdAt }: SessionState): BackgroundFile | null {
  try {
    const file = JSON.parse(readFileSync(backgroundPath(handle), "utf-8")) as BackgroundFile;
    return file.createdAt === createdAt ? file : null;
  } catch {
    return null; // None yet, or none that can be read: the next `Stop` writes a new one.
  }
}

/** Keep the list in step with the hooks. A new process has no tasks. A `/clear` keeps them
 *  and starts a new log, for which the next `Stop` tells them again. */
export function applyBackgroundEvent(state: SessionState, event: HookEvent, input: BackgroundEvent, { logId, size }: LogPosition): void {
  const file = readHeld(state);
  const isNewProcess = file === null && event === "SessionStart" && (input.source === "startup" || input.source === "resume");
  const tasks = isNewProcess ? [] : nextTasks(file?.logId === logId ? file.tasks : null, event, input, size);
  if (!tasks) return;
  const path = backgroundPath(state.handle);
  mkdirSync(runningToolsDir(state.handle), { recursive: true, mode: 0o700 });
  const next: BackgroundFile = { createdAt: state.createdAt, logId, tasks };
  writeFileSync(`${path}.tmp`, JSON.stringify(next), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}
