/** The Tasks tab unmounts when another tab of its group is shown. */
export type TaskPlace = { selected: string | null; open: string | null; scrollTop: number; nowScrollTop: number }

const places = new Map<string, TaskPlace>()

export const taskPlace = (project: string): TaskPlace =>
  places.get(project) ?? { selected: null, open: null, scrollTop: 0, nowScrollTop: 0 }

export function keepTaskPlace(project: string, change: Partial<TaskPlace>): void {
  places.set(project, { ...taskPlace(project), ...change })
}

/** By project: a task that another part of the app asks for, until the graph has shown it. */
const wanted = new Map<string, { id: string }>()
const listeners = new Set<() => void>()

export const wantedTask = (project: string): { id: string } | null => wanted.get(project) ?? null

export function wantTask(project: string, id: string | null): void {
  if (id) wanted.set(project, { id })
  else wanted.delete(project)
  listeners.forEach(listener => listener())
}

export function subscribeWantedTask(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
