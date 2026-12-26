import { useCallback, useMemo } from 'react'
import { usePolling } from './useApi'
import { ApiError } from '../lib/apiError'
import { fetchTasks, keptTasks } from '../tasks/fetchTasks'
import { buildTaskGraphModel, type TaskGraphModel } from '../tasks/taskGraphModel'

/** Mirrors `TASKS_DIR` in yaco-cli/core/paths (the UI does not import yaco-cli). */
export const TASKS_FILE_PATH = '.yaco/plan/tasks/inbox/tasks.json'

export type UseTaskGraphResult = {
  status: 'loading' | 'ready' | 'missing' | 'error'
  graph: TaskGraphModel | null
  /** `graph` is an answer of this visit and not a kept one. */
  current: boolean
  error: Error | null
  warnings: string[]
  hint?: string
  refresh: () => void
}

const POLL_INTERVAL = 60_000
const NO_WARNINGS: string[] = []

export function useTaskGraph(projectName: string): UseTaskGraphResult {
  const fetcher = useCallback((signal: AbortSignal) => fetchTasks(projectName, signal), [projectName])
  const { data, error, current, refresh } = usePolling(fetcher, POLL_INTERVAL, 'tasks', { scope: { project: projectName }, last: { answers: keptTasks, key: projectName } })

  const built = useMemo(
    () => (data ? buildTaskGraphModel(data.tasks) : null),
    [data],
  )

  // A failed refresh never takes a painted graph away; `error` says that it is old.
  const missing = error instanceof ApiError && (error.status === 403 || error.status === 404)
  if (built && (current || !missing)) return { status: 'ready', graph: built.model, current, error, warnings: built.warnings, hint: data?.hint, refresh }
  return {
    status: missing ? 'missing' : error ? 'error' : 'loading',
    graph: null,
    current,
    error: missing ? null : error,
    warnings: NO_WARNINGS,
    refresh,
  }
}
