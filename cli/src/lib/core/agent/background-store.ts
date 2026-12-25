/** Call it under the state lock of the session. */

import { existsSync, readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { writePrivateJson } from "../replace-file.ts";
import {
  backgroundPath, parseBackgroundFile, type BackgroundFile, type BackgroundKind, type BackgroundTask, type BackgroundText, type LogMoment,
} from "./background.ts";
import type { HookEvent, SessionState } from "./model.ts";

export interface BackgroundEvent {
  source?: string;
  agent_id?: string;
  tool_name?: string;
  tool_input?: unknown;
  tool_response?: unknown;
  background_tasks?: unknown;
}

export interface BackgroundMoment {
  logId: string;
  now: LogMoment;
  held: BackgroundFile | null;
}

/** From a `Stop` to the start of its hook, in ms, with a large margin. An agent that its payload
 * names can end in between. One that ended just before, and runs again, is missing until its
 * next tool call. */
const STOP_DELAY_MS = 2000;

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

const KINDS = new Map<unknown, BackgroundKind>([["shell", "shell"], ["monitor", "monitor"], ["subagent", "agent"]]);

const MAX_ENDED = 50;

const isId = (id: unknown): id is string => typeof id === "string" && id !== "";

const MAX_TEXT = 300;

const shorten = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text);

function textOf(from: unknown): BackgroundText {
  const { description, command } = (from ?? {}) as Record<string, unknown>;
  const cut = (text: unknown) => (typeof text === "string" && text.trim() ? shorten(text.trim()) : undefined);
  const [what, how] = [cut(description), cut(command)];
  return { ...(what && { description: what }), ...(how && { command: how }) };
}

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
  [...tasks.filter(({ id }) => id !== task.id), { ...tasks.find(({ id }) => id === task.id), ...task }];

const isEndedAgent = ({ kind, since }: BackgroundTask): boolean => kind === "agent" && since === null;
const endTask = (task: BackgroundTask): BackgroundTask[] => (task.kind === "agent" ? [{ ...task, since: null }] : []);

/** A task that another hook changed since the `Stop` came (`before`) is newer than the payload
 * and stays as it is. */
function replaceTasks(before: BackgroundTask[], held: BackgroundTask[], payload: unknown[], now: LogMoment): BackgroundTask[] {
  const text = (tasks: BackgroundTask[], id: string) => JSON.stringify(tasks.find((task) => task.id === id));
  const isNewer = (id: string) => text(before, id) !== text(held, id);
  const since = { ...now, time: now.time - STOP_DELAY_MS };
  const running = payload.flatMap((entry): BackgroundTask[] => {
    const { id, type } = (entry ?? {}) as { id?: unknown; type?: unknown };
    const kind = KINDS.get(type);
    return kind && isId(id) && !isNewer(id) ? [{ id, kind, since, ...textOf(entry) }] : [];
  });
  const others = held.filter(({ id }) => !running.some((task) => task.id === id));
  return [...others.flatMap((task) => (isNewer(task.id) ? [task] : endTask(task))), ...running];
}

function nextTasks(held: BackgroundTask[], event: HookEvent, input: BackgroundEvent, now: LogMoment): BackgroundTask[] | null {
  if (event === "PreToolUse") {
    // An agent that waited for its own shell wakes up, and no tool of the parent tells it.
    const agent = held.find(({ id, kind }) => kind === "agent" && id === input.agent_id);
    return agent ? setTask(held, { ...agent, since: now }) : null;
  }
  if (event !== "PostToolUse") return null;
  const response = (input.tool_response ?? {}) as Record<string, unknown>;
  const started = startedTask(input.tool_name, response);
  if (started) return setTask(held, { ...started, since: now, ...(input.tool_name === "SendMessage" ? {} : textOf(input.tool_input)) });
  if (input.tool_name !== "TaskStop") return null;
  return held.flatMap((task) => (task.id === response.task_id ? endTask(task) : [task]));
}

function nextFile(state: SessionState, event: HookEvent, input: BackgroundEvent, { logId, now, held: before }: BackgroundMoment): Omit<BackgroundFile, "createdAt"> | null {
  const file = readHeld(state);
  if (event === "SessionStart") {
    if (!file) return input.source === "startup" || input.source === "resume" ? { logId, isComplete: true, tasks: [] } : null;
    return file.logId === logId ? null : { logId, isComplete: false, tasks: file.tasks };
  }
  if (event === "Stop" || event === "StopFailure") {
    if (!Array.isArray(input.background_tasks)) return null;
    return { logId, isComplete: true, tasks: replaceTasks(before?.tasks ?? [], file?.tasks ?? [], input.background_tasks, now) };
  }
  if (file?.logId !== logId) return null;
  const tasks = nextTasks(file.tasks, event, input, now);
  return tasks && { ...file, tasks };
}

export function applyBackgroundEvent(state: SessionState, event: HookEvent, input: BackgroundEvent, moment: BackgroundMoment): void {
  const file = nextFile(state, event, input, moment);
  if (!file) return;
  const forgotten = new Set(file.tasks.filter(isEndedAgent).slice(0, -MAX_ENDED));
  const next: BackgroundFile = { ...file, createdAt: state.createdAt, tasks: file.tasks.filter((task) => !forgotten.has(task)) };
  writePrivateJson(backgroundPath(state.handle), next);
}
