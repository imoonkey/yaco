import { useCallback, useMemo } from 'react'
import { usePolling } from './useApi'
import { ApiError } from '../lib/apiError'
import { fetchTasks } from '../tasks/fetchTasks'
import { buildTaskGraphModel, type TaskGraphModel } from '../tasks/taskGraphModel'

/** Mirrors `TASKS_DIR` in yaco-cli/core/paths (the UI does not import yaco-cli). */
export const TASKS_FILE_PATH = '.yaco/plan/tasks/inbox/tasks.json'

export type UseTaskGraphResult = {
  status: 'loading' | 'ready' | 'missing' | 'error'
  graph: TaskGraphModel | null
  error: Error | null
  warnings: string[]
  refresh: () => void
}

const POLL_INTERVAL = 60_000
const NO_WARNINGS: string[] = []

export function useTaskGraph(projectName: string): UseTaskGraphResult {
  const fetcher = useCallback(async (signal: AbortSignal) => ({ projectName, ...await fetchTasks(projectName, signal) }), [projectName])
  // The 'tasks' channel fires only on .yaco/plan/tasks writes, so unrelated file edits
  // do not refetch the payload.
  const { data, error, refresh } = usePolling(fetcher, POLL_INTERVAL, 'tasks', { scope: { project: projectName } })

  const built = useMemo(
    () => (data?.projectName === projectName ? buildTaskGraphModel(data.tasks) : null),
    [data, projectName],
  )

  // A failed refresh never takes a painted graph away.
  if (built) return { status: 'ready', graph: built.model, error: null, warnings: built.warnings, refresh }
  const missing = error instanceof ApiError && (error.status === 403 || error.status === 404)
  return {
    status: missing ? 'missing' : error ? 'error' : 'loading',
    graph: null,
    error: missing ? null : error,
    warnings: NO_WARNINGS,
    refresh,
  }
}
