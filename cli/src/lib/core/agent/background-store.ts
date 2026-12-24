/** The writer of the background work: which tasks the hooks of Claude have named. Call it
 *  under the state lock of the session. The reader is `background.ts`. */

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import {
  backgroundPath, parseBackgroundFile, type BackgroundFile, type BackgroundKind, type BackgroundTask, type LogMoment,
} from "./background.ts";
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

/** What there was when a hook event came. A `Stop` waits before it is applied. */
export interface BackgroundMoment {
  logId: string;
  now: LogMoment;
  held: BackgroundFile | null;
}

/** From a `Stop` to the start of its hook, in ms, with a large margin. An agent that its
 *  payload names can end in between. One that ended just before, and runs again, is missing
 *  until its next tool call. */
const STOP_DELAY_MS = 2000;

/** Take it at once. `startedAt` is when the hook began. */
export function backgroundMoment(state: SessionState, transcriptPath: string, startedAt = performance.timeOrigin): BackgroundMoment {
  return {
    logId: basename(transcriptPath, ".jsonl"),
    now: { size: statSync(transcriptPath, { throwIfNoEntry: false })?.size ?? 0, time: startedAt },
    held: readHeld(state),
  };
}

function readHeld({ handle, createdAt }: SessionState): BackgroundFile | null {
  const path = backgroundPath(handle);
  return existsSync(path) ? parseBackgroundFile(readFileSync(path, "utf-8"), createdAt) : null;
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

const isEndedAgent = ({ kind, since }: BackgroundTask): boolean => kind === "agent" && since === null;
/** An agent that ended can wake up; a shell or a monitor cannot. */
const endTask = (task: BackgroundTask): BackgroundTask[] => (task.kind === "agent" ? [{ ...task, since: null }] : []);

/** All that runs, as the payload of a `Stop` tells it. A task that another hook changed since
 *  the `Stop` came (`before`) is newer than the payload and stays as it is. */
function replaceTasks(before: BackgroundTask[], held: BackgroundTask[], payload: unknown[], now: LogMoment): BackgroundTask[] {
  const text = (tasks: BackgroundTask[], id: string) => JSON.stringify(tasks.find((task) => task.id === id));
  const isNewer = (id: string) => text(before, id) !== text(held, id);
  const since = { ...now, time: now.time - STOP_DELAY_MS };
  const running = payload.flatMap((entry): BackgroundTask[] => {
    const { id, type } = (entry ?? {}) as { id?: unknown; type?: unknown };
    const kind = KINDS.get(type);
    return kind && isId(id) && !isNewer(id) ? [{ id, kind, since }] : [];
  });
  const others = held.filter(({ id }) => !running.some((task) => task.id === id));
  return [...others.flatMap((task) => (isNewer(task.id) ? [task] : endTask(task))), ...running];
}

/** The list after an event that is no `Stop`, or null when it says nothing new. */
function nextTasks(held: BackgroundTask[], event: HookEvent, input: BackgroundEvent, now: LogMoment): BackgroundTask[] | null {
  if (event === "PreToolUse") {
    // An agent that waited for its own shell wakes up, and no tool of the parent tells it.
    const agent = held.find(({ id, kind }) => kind === "agent" && id === input.agent_id);
    return agent ? setTask(held, { ...agent, since: now }) : null;
  }
  if (event !== "PostToolUse") return null;
  const response = (input.tool_response ?? {}) as Record<string, unknown>;
  const started = startedTask(input.tool_name, response);
  if (started) return setTask(held, { ...started, since: now });
  if (input.tool_name !== "TaskStop") return null;
  return held.flatMap((task) => (task.id === response.task_id ? endTask(task) : [task]));
}

function nextFile(state: SessionState, event: HookEvent, input: BackgroundEvent, { logId, now, held: before }: BackgroundMoment): Omit<BackgroundFile, "createdAt"> | null {
  const file = readHeld(state);
  if (event === "SessionStart") {
    // A new process has no tasks. A `/clear` keeps them, and its agents can still wake up.
    if (!file) return input.source === "startup" || input.source === "resume" ? { logId, isComplete: true, tasks: [] } : null;
    return file.logId === logId ? null : { logId, isComplete: false, tasks: file.tasks.flatMap(endTask) };
  }
  const tasksOf = (held: BackgroundFile | null) => (held?.logId === logId ? held.tasks : []);
  if (event === "Stop" || event === "StopFailure") {
    if (!Array.isArray(input.background_tasks)) return null;
    return { logId, isComplete: true, tasks: replaceTasks(tasksOf(before), tasksOf(file), input.background_tasks, now) };
  }
  if (file?.logId !== logId) return null;
  const tasks = nextTasks(file.tasks, event, input, now);
  return tasks && { ...file, tasks };
}

/** Keep the list in step with the hooks. */
export function applyBackgroundEvent(state: SessionState, event: HookEvent, input: BackgroundEvent, moment: BackgroundMoment): void {
  const file = nextFile(state, event, input, moment);
  if (!file) return;
  const forgotten = new Set(file.tasks.filter(isEndedAgent).slice(0, -MAX_ENDED));
  const next: BackgroundFile = { ...file, createdAt: state.createdAt, tasks: file.tasks.filter((task) => !forgotten.has(task)) };
  const path = backgroundPath(state.handle);
  mkdirSync(runningToolsDir(state.handle), { recursive: true, mode: 0o700 });
  writeFileSync(`${path}.tmp`, JSON.stringify(next), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}
