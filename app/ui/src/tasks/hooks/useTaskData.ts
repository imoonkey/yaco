import { useState, useEffect, useCallback, useMemo } from 'react'
import { useSSERefresh } from '../../hooks/useSSE'
import { ApiError } from '../../lib/apiError'
import { coalesce } from '../../lib/refresh'
import { fetchTasks } from '../fetchTasks'
import { normalizeTask, normalizeTaskMap, type TaskV2, type RawTaskV2 } from '../model/taskModel'
import { toast } from 'sonner'

const API = '/api'
const POLL_INTERVAL = 60_000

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
  const [tasks, setTasks] = useState<Map<string, TaskV2>>(new Map())
  const [error, setError] = useState<Error | null>(null)
  const [loading, setLoading] = useState(true)

  const load = useMemo(() => coalesce(async () => {
    if (document.hidden) return
    try {
      const { tasks } = await fetchTasks(projectName)
      setTasks(normalizeTaskMap(tasks))
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)))
    }
    setLoading(false)
  }), [projectName])
  const refresh = useCallback(() => { void load() }, [load])
  // 'tasks' fires only on plan/tasks writes (not every file change), so the task
  // payload isn't refetched on unrelated edits — same channel as useTaskGraph.
  useSSERefresh('tasks', refresh)

  useEffect(() => {
    refresh()
    const id = setInterval(refresh, POLL_INTERVAL)
    return () => clearInterval(id)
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
      refresh()
      toast.error(e instanceof Error ? e.message : 'Failed to update task')
    }
  }, [tasks, base, refresh])

  const createTask = useCallback(async (id: string, task: RawTaskV2) => {
    setTasks(new Map(tasks).set(id, normalizeTask(id, task)))
    try {
      await fetchApi(`${base}/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(task),
      })
    } catch (e) {
      refresh()
      toast.error(e instanceof Error ? e.message : 'Failed to create task')
    }
  }, [tasks, base, refresh])

  const deleteTask = useCallback(async (id: string) => {
    const next = new Map(tasks)
    next.delete(id)
    setTasks(next)
    try {
      await fetchApi(`${base}/${encodeURIComponent(id)}`, { method: 'DELETE' })
    } catch (e) {
      refresh()
      toast.error(e instanceof Error ? e.message : 'Failed to delete task')
    }
  }, [tasks, base, refresh])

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
      refresh()
      toast.error(e instanceof Error ? e.message : 'Failed to bulk update tasks')
    }
  }, [tasks, base, refresh])

  return {
    tasks,
    loading,
    error,
    refresh,
    mutate: { updateTask, createTask, deleteTask, bulkUpdate },
  }
}
