import { fetchJson } from '../hooks/useApi'
import type { RawTaskV2 } from './model/taskModel'

type TaskList = { tasks: Record<string, RawTaskV2> }

const started = new Map<string, Promise<TaskList>>()

/** The task list of a project. The graph and the detail panel ask for it in the same
 *  tick; one request answers both. Read only: the callers share the objects. */
export function fetchTasks(projectName: string, signal: AbortSignal): Promise<TaskList> {
  let list = started.get(projectName)
  if (!list) {
    list = fetchJson<TaskList>(`/tasks/${encodeURIComponent(projectName)}`, signal)
    started.set(projectName, list)
    setTimeout(() => started.delete(projectName), 0)
  }
  return list
}
