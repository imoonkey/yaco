import type { AgentSession } from '../types'

export interface SessionLineageRow {
  session: AgentSession
  depth: number
  hasChildren: boolean
}

/** Depth first, in the order of the input. A session whose parent is not in the list is a root. */
export function buildSessionLineage(sessions: AgentSession[]): SessionLineageRow[] {
  const present = new Set(sessions.map(s => s.name))
  const childrenByParent = new Map<string, AgentSession[]>()
  for (const s of sessions) {
    const parent = s.parentSession
    if (parent && parent !== s.name && present.has(parent)) {
      const siblings = childrenByParent.get(parent) ?? []
      siblings.push(s)
      childrenByParent.set(parent, siblings)
    }
  }

  const rows: SessionLineageRow[] = []
  const visited = new Set<string>()

  const walk = (session: AgentSession, depth: number): void => {
    if (visited.has(session.name)) return
    visited.add(session.name)
    rows.push({ session, depth, hasChildren: childrenByParent.has(session.name) })
    for (const child of childrenByParent.get(session.name) ?? []) {
      walk(child, depth + 1)
    }
  }

  const isRoot = (s: AgentSession): boolean => {
    const parent = s.parentSession
    return !parent || parent === s.name || !present.has(parent)
  }

  for (const s of sessions) {
    if (isRoot(s)) walk(s, 0)
  }
  // Sessions in a cycle have no root: show them too.
  for (const s of sessions) {
    walk(s, 0)
  }

  return rows
}

/** With a visited set: a wrong parent link can make a cycle. */
export function collectSubtree(sessions: AgentSession[], rootName: string): string[] {
  const childrenByParent = new Map<string, AgentSession[]>()
  for (const s of sessions) {
    const parent = s.parentSession
    if (parent && parent !== s.name) {
      const siblings = childrenByParent.get(parent) ?? []
      siblings.push(s)
      childrenByParent.set(parent, siblings)
    }
  }

  if (!sessions.some(s => s.name === rootName)) return []

  const collected: string[] = []
  const visited = new Set<string>()
  const walk = (name: string): void => {
    if (visited.has(name)) return
    visited.add(name)
    collected.push(name)
    for (const child of childrenByParent.get(name) ?? []) walk(child.name)
  }
  walk(rootName)
  return collected
}

/** The rows must be in lineage order, with each subtree in one piece. */
export function filterCollapsedRows<Row extends SessionLineageRow>(
  rows: Row[],
  collapsed: Set<string>,
): Row[] {
  const out: Row[] = []
  let hiddenBelow = Infinity
  for (const row of rows) {
    if (row.depth > hiddenBelow) continue
    hiddenBelow = collapsed.has(row.session.name) ? row.depth : Infinity
    out.push(row)
  }
  return out
}
