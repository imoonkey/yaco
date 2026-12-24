import { useState, useCallback, useMemo } from 'react'
import { API, usePolling } from '../../hooks/useApi'
import { assertOk } from '../../lib/apiError'
import { fetchTasks } from '../fetchTasks'
import { normalizeTask, normalizeTaskMap, type TaskV2, type RawTaskV2 } from '../model/taskModel'
import { toast } from 'sonner'

const POLL_INTERVAL = 60_000
const NO_TASKS = new Map<string, TaskV2>()

/** The tasks that go to `done` now, over a remount of the tab. Each request runs the gate. */
const checkingTasks = new Set<string>()

export type UpdateTask = (id: string, patch: Partial<RawTaskV2>) => Promise<void>

export function useTaskData(projectName: string): { tasks: Map<string, TaskV2>; updateTask: UpdateTask } {
  const fetcher = useCallback((signal: AbortSignal) => fetchTasks(projectName, signal), [projectName])
  // 'tasks' fires only on plan/tasks writes (not every file change), so the task
  // payload isn't refetched on unrelated edits — same channel as useTaskGraph.
  const { data, refresh } = usePolling(fetcher, POLL_INTERVAL, 'tasks', { scope: { project: projectName } })
  const loaded = useMemo(() => (data ? normalizeTaskMap(data.tasks) : NO_TASKS), [data])

  // Optimistic edits: they show until an answer with other content comes, or an edit fails.
  const [edited, setEdited] = useState<{ of: Map<string, TaskV2>; tasks: Map<string, TaskV2> } | null>(null)
  const tasks = edited?.of === loaded ? edited.tasks : loaded
  const setTasks = useCallback((next: Map<string, TaskV2>) => setEdited({ of: loaded, tasks: next }), [loaded])
  const revert = useCallback(() => {
    setEdited(null)
    void refresh()
  }, [refresh])

  const updateTask = useCallback(async (id: string, patch: Partial<RawTaskV2>) => {
    const existing = tasks.get(id)
    // `done` is no optimistic edit: the checks of the project run first and can refuse it.
    const checking = patch.state === 'done' ? `task-done:${projectName}/${id}` : null
    if (checking) {
      if (checkingTasks.has(checking)) return
      checkingTasks.add(checking)
      toast.loading(`Checking the project before "${existing?.title ?? id}" is done…`, { id: checking })
    } else if (existing) {
      const merged = { ...existing, ...patch }
      setTasks(new Map(tasks).set(id, normalizeTask(id, merged as RawTaskV2)))
    }
    try {
      const res = await fetch(`${API}/tasks/${encodeURIComponent(projectName)}/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      })
      await assertOk(res)
    } catch (e) {
      revert()
      toast.error(e instanceof Error ? e.message : 'Failed to update task')
    } finally {
      if (checking) {
        checkingTasks.delete(checking)
        toast.dismiss(checking)
      }
    }
  }, [tasks, setTasks, projectName, revert])

  return { tasks, updateTask }
}
