import type { TaskGraphTask } from './taskGraphModel'

export const DURATION: Record<string, number> = { xs: 1, s: 2, m: 3, l: 5, xl: 8 }
export const DEFAULT_DURATION = DURATION.m

export interface GanttEntry {
  start: number
  finish: number
  duration: number
  assumed: boolean
  slack: number
  critical: boolean
  cycle: boolean
  isSummary: boolean
}

export interface GanttSchedule {
  entries: Map<string, GanttEntry>
  makespan: number
}

interface ScheduleInput {
  tasks: Map<string, TaskGraphTask>
  subtreeIdsByTask: Map<string, string[]>
}

function durationOf(task: TaskGraphTask): { duration: number; assumed: boolean } {
  const est = task.estimate
  if (est && Object.hasOwn(DURATION, est)) return { duration: DURATION[est], assumed: false }
  return { duration: DEFAULT_DURATION, assumed: true }
}

const byId = (a: string, b: string) => a.localeCompare(b)

function buildEffPreds(
  S: string[],
  sSet: Set<string>,
  tasks: Map<string, TaskGraphTask>,
  subtreeIdsByTask: Map<string, string[]>,
): Map<string, Set<string>> {
  const isLeaf = (id: string) => tasks.get(id)?.hasChildren === false

  const leavesOf = (id: string) => (subtreeIdsByTask.get(id) ?? []).filter(isLeaf)

  function ancestors(id: string): string[] {
    const out: string[] = []
    const seen = new Set<string>()
    let cur = tasks.get(id)?.parent ?? null
    while (cur && !seen.has(cur)) {
      seen.add(cur)
      out.push(cur)
      cur = tasks.get(cur)?.parent ?? null
    }
    return out
  }

  const effPreds = new Map<string, Set<string>>()
  for (const L of S) {
    const task = tasks.get(L)!
    const rawPreds = new Set<string>(task.depends)
    for (const a of ancestors(L)) {
      for (const dep of tasks.get(a)?.depends ?? []) rawPreds.add(dep)
    }
    const preds = new Set<string>()
    for (const d of rawPreds) {
      for (const leaf of leavesOf(d)) {
        if (leaf !== L && sSet.has(leaf)) preds.add(leaf)
      }
    }
    effPreds.set(L, preds)
  }
  return effPreds
}

/** What is in a cycle goes last, so that every id has a place. */
export function topoSort(
  ids: string[],
  edges: [from: string, to: string][],
  compare: (a: string, b: string) => number,
): { order: string[]; cycleNodes: Set<string>; successors: Map<string, string[]> } {
  const inDegree = new Map(ids.map(id => [id, 0]))
  const successors = new Map<string, string[]>(ids.map(id => [id, []]))
  for (const [from, to] of edges) {
    successors.get(from)!.push(to)
    inDegree.set(to, inDegree.get(to)! + 1)
  }

  const queue = ids.filter(id => inDegree.get(id) === 0).sort(compare)
  const order: string[] = []
  while (queue.length) {
    const node = queue.shift()!
    order.push(node)
    for (const next of successors.get(node)!) {
      const degree = inDegree.get(next)! - 1
      inDegree.set(next, degree)
      if (degree === 0) {
        const at = queue.findIndex(q => compare(next, q) < 0)
        queue.splice(at === -1 ? queue.length : at, 0, next)
      }
    }
  }

  const emitted = new Set(order)
  const cycleNodes = new Set(ids.filter(id => !emitted.has(id)))
  return { order: [...order, ...[...cycleNodes].sort(compare)], cycleNodes, successors }
}

export function computeGanttSchedule(
  input: ScheduleInput,
  visibleSet: Set<string>,
): GanttSchedule {
  const { tasks, subtreeIdsByTask } = input
  const entries = new Map<string, GanttEntry>()

  const S = [...visibleSet].filter(id => tasks.get(id)?.hasChildren === false)
  if (S.length === 0) return { entries, makespan: 0 }
  const sSet = new Set(S)

  const effPreds = buildEffPreds(S, sSet, tasks, subtreeIdsByTask)
  const edges = S.flatMap(L => [...effPreds.get(L)!].map((p): [string, string] => [p, L]))
  const { order, cycleNodes, successors } = topoSort(S, edges, byId)

  let makespan = 0
  for (const id of order) {
    const { duration, assumed } = durationOf(tasks.get(id)!)
    const start = Math.max(0, ...[...effPreds.get(id)!].map(p => entries.get(p)?.finish ?? 0))
    const finish = start + duration
    makespan = Math.max(makespan, finish)
    entries.set(id, { start, finish, duration, assumed, slack: 0, critical: false, cycle: cycleNodes.has(id), isSummary: false })
  }

  const latestStart = new Map<string, number>()
  for (const id of order.toReversed()) {
    const entry = entries.get(id)!
    // Without the successors in a cycle that have no value yet.
    const latestFinish = Math.min(makespan, ...successors.get(id)!.map(next => latestStart.get(next) ?? makespan))
    latestStart.set(id, latestFinish - entry.duration)
    entry.slack = latestFinish - entry.finish
    entry.critical = !entry.cycle && entry.slack === 0
  }

  for (const id of visibleSet) {
    const task = tasks.get(id)
    if (!task?.hasChildren) continue
    const leaves = (subtreeIdsByTask.get(id) ?? []).filter(x => sSet.has(x))
    if (leaves.length === 0) continue

    const parts = leaves.map(leaf => entries.get(leaf)!)
    const start = Math.min(...parts.map(e => e.start))
    const finish = Math.max(...parts.map(e => e.finish))
    entries.set(id, {
      start,
      finish,
      duration: finish - start,
      assumed: false,
      slack: Math.min(...parts.map(e => e.slack)),
      critical: parts.some(e => e.critical),
      cycle: parts.some(e => e.cycle),
      isSummary: true,
    })
  }

  return { entries, makespan }
}
