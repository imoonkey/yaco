/** The Tasks tab unmounts when another tab of its group is shown. */
export type TaskPlace = { selected: string | null; open: string | null; scrollTop: number; nowScrollTop: number }

const places = new Map<string, TaskPlace>()
const listeners = new Set<() => void>()

export const taskPlace = (project: string): TaskPlace =>
  places.get(project) ?? { selected: null, open: null, scrollTop: 0, nowScrollTop: 0 }

export function keepTaskPlace(project: string, change: Partial<TaskPlace>): void {
  places.set(project, { ...taskPlace(project), ...change })
  listeners.forEach(listener => listener())
}

export function subscribeTaskPlaces(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
