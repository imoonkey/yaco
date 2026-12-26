import { useState, useCallback, useMemo } from 'react'
import { API, usePolling } from '../../hooks/useApi'
import { offerCopy } from '../../lib/offerCopy'
import { toastFailure, write } from '../../lib/write'
import { fetchTasks, keptTasks } from '../fetchTasks'
import { normalizeTask, normalizeTaskMap, type TaskV2, type RawTaskV2 } from '../model/taskModel'
import { toast } from 'sonner'

const POLL_INTERVAL = 60_000
/** The server ends the checks of a `done` after 290 s. */
const DONE_LIMIT_MS = 300_000
const NO_TASKS = new Map<string, TaskV2>()

/** The tasks that go to `done` now, over a remount of the tab. */
const checkingTasks = new Map<string, 'waits' | 'sent'>()
/** Each `done` runs the gate in the checkout of the project and keeps a connection of the
 * browser, so the next one waits for its answer. */
const lastDone = new Map<string, Promise<void>>()

export type UpdateTask = (id: string, patch: Partial<RawTaskV2>) => Promise<void>

export function useTaskData(projectName: string): { tasks: Map<string, TaskV2>; updateTask: UpdateTask; refresh: () => Promise<void> } {
  const fetcher = useCallback((signal: AbortSignal) => fetchTasks(projectName, signal), [projectName])
  const { data, refresh } = usePolling(fetcher, POLL_INTERVAL, 'tasks', { scope: { project: projectName }, last: { answers: keptTasks, key: projectName } })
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
    // The checks of the project run first and can refuse it, so it is no optimistic edit.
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
      await write('PATCH', `${API}/tasks/${encodeURIComponent(projectName)}/${encodeURIComponent(id)}`, patch, isDone ? DONE_LIMIT_MS : undefined)
    } catch (e) {
      revert()
      toastFailure(`update ${title}`, e)
      for (const text of [patch.title, patch.description, patch.note]) {
        if (text) offerCopy(`Your text for ${title}`, text)
      }
    } finally {
      endTurn()
      if (isDone) {
        if (lastDone.get(projectName) === turn) lastDone.delete(projectName)
        checkingTasks.delete(checking)
        toast.dismiss(checking)
      }
    }
  }, [tasks, setTasks, projectName, revert])

  return { tasks, updateTask, refresh }
}
