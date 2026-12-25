import { fetchJson } from '../hooks/useApi'
import { lastAnswers } from '../lib/lastAnswers'
import type { RawTaskV2 } from './model/taskModel'

type TaskList = { tasks: Record<string, RawTaskV2>; hint?: string }

/** A list can be some MB. */
export const keptTasks = lastAnswers<TaskList>(4)

const started = new Map<string, Promise<TaskList>>()

/** The graph and the detail panel ask in the same tick, and one request answers both. Read only:
 * the callers share the objects. */
export function fetchTasks(projectName: string, signal: AbortSignal): Promise<TaskList> {
  let list = started.get(projectName)
  if (!list) {
    list = fetchJson<TaskList>(`/tasks/${encodeURIComponent(projectName)}`, signal)
    started.set(projectName, list)
    setTimeout(() => started.delete(projectName), 0)
  }
  return list
}
