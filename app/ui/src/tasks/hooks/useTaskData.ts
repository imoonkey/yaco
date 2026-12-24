import { useState, useCallback, useMemo } from 'react'
import { usePolling } from '../../hooks/useApi'
import { ApiError } from '../../lib/apiError'
import { fetchTasks } from '../fetchTasks'
import { normalizeTask, normalizeTaskMap, type TaskV2, type RawTaskV2 } from '../model/taskModel'
import { toast } from 'sonner'

const API = '/api'
const POLL_INTERVAL = 60_000
const NO_TASKS = new Map<string, TaskV2>()

export type TaskMutations = {
  updateTask: (id: string, patch: Partial<RawTaskV2>) => Promise<void>
  createTask: (id: string, task: RawTaskV2) => Promise<void>
  deleteTask: (id: string) => Promise<void>
  bulkUpdate: (ids: string[], patch: Partial<RawTaskV2>) => Promise<void>
}

export type UseTaskDataResult = {
  tasks: Map<string, TaskV2>
  loading: boolean
  error: Error | null
  refresh: () => void
  mutate: TaskMutations
}

async function fetchApi<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API}${path}`, init)
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new ApiError(res.status, body)
  }
  return res.json()
}

export function useTaskData(projectName: string): UseTaskDataResult {
  const fetcher = useCallback(async (signal: AbortSignal) => ({ projectName, ...await fetchTasks(projectName, signal) }), [projectName])
  // 'tasks' fires only on plan/tasks writes (not every file change), so the task
  // payload isn't refetched on unrelated edits — same channel as useTaskGraph.
  const { data, error, loading, refresh } = usePolling(fetcher, POLL_INTERVAL, 'tasks', { scope: { project: projectName } })
  const loaded = useMemo(() => (data?.projectName === projectName ? normalizeTaskMap(data.tasks) : NO_TASKS), [data, projectName])

  // Optimistic edits: they show until an answer with other content comes, or an edit fails.
  const [edited, setEdited] = useState<{ of: Map<string, TaskV2>; tasks: Map<string, TaskV2> } | null>(null)
  const tasks = edited?.of === loaded ? edited.tasks : loaded
  const setTasks = useCallback((next: Map<string, TaskV2>) => setEdited({ of: loaded, tasks: next }), [loaded])
  const revert = useCallback(() => {
    setEdited(null)
    void refresh()
  }, [refresh])

  const base = `/tasks/${encodeURIComponent(projectName)}`

  const updateTask = useCallback(async (id: string, patch: Partial<RawTaskV2>) => {
    const existing = tasks.get(id)
    if (existing) {
      const merged = { ...existing, ...patch }
      setTasks(new Map(tasks).set(id, normalizeTask(id, merged as RawTaskV2)))
    }
    try {
      await fetchApi(`${base}/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      })
    } catch (e) {
      revert()
      toast.error(e instanceof Error ? e.message : 'Failed to update task')
    }
  }, [tasks, setTasks, base, revert])

  const createTask = useCallback(async (id: string, task: RawTaskV2) => {
    setTasks(new Map(tasks).set(id, normalizeTask(id, task)))
    try {
      await fetchApi(`${base}/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(task),
      })
    } catch (e) {
      revert()
      toast.error(e instanceof Error ? e.message : 'Failed to create task')
    }
  }, [tasks, setTasks, base, revert])

  const deleteTask = useCallback(async (id: string) => {
    const next = new Map(tasks)
    next.delete(id)
    setTasks(next)
    try {
      await fetchApi(`${base}/${encodeURIComponent(id)}`, { method: 'DELETE' })
    } catch (e) {
      revert()
      toast.error(e instanceof Error ? e.message : 'Failed to delete task')
    }
  }, [tasks, setTasks, base, revert])

  const bulkUpdate = useCallback(async (ids: string[], patch: Partial<RawTaskV2>) => {
    const next = new Map(tasks)
    for (const id of ids) {
      const existing = next.get(id)
      if (existing) {
        const merged = { ...existing, ...patch }
        next.set(id, normalizeTask(id, merged as RawTaskV2))
      }
    }
    setTasks(next)
    try {
      await fetchApi(`${base}/bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, patch }),
      })
    } catch (e) {
      revert()
      toast.error(e instanceof Error ? e.message : 'Failed to bulk update tasks')
    }
  }, [tasks, setTasks, base, revert])

  return {
    tasks,
    loading,
    error,
    refresh,
    mutate: { updateTask, createTask, deleteTask, bulkUpdate },
  }
}
