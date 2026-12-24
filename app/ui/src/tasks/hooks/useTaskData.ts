import { useState, useCallback, useMemo } from 'react'
import { API, usePolling } from '../../hooks/useApi'
import { assertOk } from '../../lib/apiError'
import { fetchTasks } from '../fetchTasks'
import { normalizeTask, normalizeTaskMap, type TaskV2, type RawTaskV2 } from '../model/taskModel'
import { toast } from 'sonner'

const POLL_INTERVAL = 60_000
const NO_TASKS = new Map<string, TaskV2>()

/** The tasks that go to `done` now, over a remount of the tab. */
const checkingTasks = new Map<string, 'waits' | 'sent'>()
/** The last `done` of each project that has no answer. Each one runs the gate in the checkout of the project
 *  and keeps a connection of the browser, so the next one waits for its answer. */
const lastDone = new Map<string, Promise<void>>()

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
    const checking = `task-done:${projectName}/${id}`
    let endTurn!: () => void
    const turn = new Promise<void>(resolve => { endTurn = resolve })
    const isDone = patch.state === 'done'
    const title = `"${existing?.title ?? id}"`
    const before = lastDone.get(projectName)
    if (isDone) {
      if (checkingTasks.has(checking)) return
      checkingTasks.set(checking, 'waits')
      if (before) toast.loading(`${title} waits for the check of another task. Keep this page open…`, { id: checking })
    } else {
      // Another state takes the place of a `done` that still waits.
      if (patch.state && checkingTasks.get(checking) === 'waits') {
        checkingTasks.delete(checking)
        toast.dismiss(checking)
      }
      if (existing) setTasks(new Map(tasks).set(id, normalizeTask(id, { ...existing, ...patch } as RawTaskV2)))
    }
    try {
      if (isDone) {
        lastDone.set(projectName, turn)
        if (before) await before
        if (!checkingTasks.has(checking)) return
        checkingTasks.set(checking, 'sent')
        toast.loading(`Checking the project before ${title} is done…`, { id: checking })
      }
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
      endTurn()
      if (isDone) {
        if (lastDone.get(projectName) === turn) lastDone.delete(projectName)
        checkingTasks.delete(checking)
        toast.dismiss(checking)
      }
    }
  }, [tasks, setTasks, projectName, revert])

  return { tasks, updateTask }
}
