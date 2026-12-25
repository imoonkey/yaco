import { describe, it, expect } from 'vitest'
import { buildSessionLineage, filterCollapsedRows, collectSubtree } from '../sessionLineage'
import type { AgentSession, SessionStatus } from '../../types'

function makeSession(name: string, parentSession?: string, status: SessionStatus = 'idle'): AgentSession {
  return { name, provider: 'claude', status, project: 'test', summary: '', parentSession }
}

/** Flatten rows to `[name, depth]` pairs for compact assertions. */
function flat(sessions: AgentSession[]): Array<[string, number]> {
  return buildSessionLineage(sessions).map(r => [r.session.name, r.depth])
}

describe('buildSessionLineage', () => {
  it('renders a flat list with no lineage as all roots at depth 0', () => {
    const sessions = [makeSession('a'), makeSession('b'), makeSession('c')]
    expect(flat(sessions)).toEqual([['a', 0], ['b', 0], ['c', 0]])
  })

  it('takes a session that is its own parent for a root without children', () => {
    expect(buildSessionLineage([makeSession('a', 'a')])).toMatchObject([{ depth: 0, hasChildren: false }])
  })

  it('nests a child immediately after its parent, indented one level', () => {
    const sessions = [makeSession('parent'), makeSession('child', 'parent')]
    expect(flat(sessions)).toEqual([['parent', 0], ['child', 1]])
  })

  it('renders descendants depth-first with increasing depth', () => {
    const sessions = [
      makeSession('root'),
      makeSession('child', 'root'),
      makeSession('grandchild', 'child'),
    ]
    expect(flat(sessions)).toEqual([['root', 0], ['child', 1], ['grandchild', 2]])
  })

  it('places a child immediately after its parent even when listed later', () => {
    const sessions = [
      makeSession('parent'),
      makeSession('other'),
      makeSession('child', 'parent'),
    ]
    expect(flat(sessions)).toEqual([['parent', 0], ['child', 1], ['other', 0]])
  })

  it('preserves sibling input order under a shared parent', () => {
    const sessions = [
      makeSession('parent'),
      makeSession('c2', 'parent'),
      makeSession('c1', 'parent'),
    ]
    expect(flat(sessions)).toEqual([['parent', 0], ['c2', 1], ['c1', 1]])
  })

  it('renders a session as a root when its parent is not visible', () => {
    const sessions = [makeSession('orphan', 'missing-parent')]
    expect(flat(sessions)).toEqual([['orphan', 0]])
  })

  it('treats a self-referencing parent as a root', () => {
    const sessions = [makeSession('loop', 'loop')]
    expect(flat(sessions)).toEqual([['loop', 0]])
  })

  it('breaks a two-node cycle without looping and renders every session once', () => {
    const sessions = [makeSession('a', 'b'), makeSession('b', 'a')]
    const rows = flat(sessions)
    expect(rows.map(r => r[0]).sort()).toEqual(['a', 'b'])
    // First node in input order anchors the cycle as a root.
    expect(rows[0]).toEqual(['a', 0])
  })

  it('renders each session exactly once across a forest', () => {
    const sessions = [
      makeSession('r1'),
      makeSession('r1c', 'r1'),
      makeSession('r2'),
      makeSession('r2c', 'r2'),
    ]
    expect(flat(sessions)).toEqual([
      ['r1', 0], ['r1c', 1], ['r2', 0], ['r2c', 1],
    ])
  })

  it('flags hasChildren only on sessions that have a visible child', () => {
    const sessions = [makeSession('parent'), makeSession('child', 'parent')]
    expect(buildSessionLineage(sessions).map(r => [r.session.name, r.hasChildren]))
      .toEqual([['parent', true], ['child', false]])
  })

  it('does not flag hasChildren when the only child is not visible', () => {
    const sessions = [makeSession('parent')]
    expect(buildSessionLineage(sessions).map(r => r.hasChildren)).toEqual([false])
  })
})

describe('filterCollapsedRows', () => {
  const names = (rows: ReturnType<typeof buildSessionLineage>) => rows.map(r => r.session.name)
  const lineage = () => buildSessionLineage([
    makeSession('root'),
    makeSession('child', 'root'),
    makeSession('grandchild', 'child'),
    makeSession('sibling'),
  ])

  it('is a no-op when nothing is collapsed', () => {
    const rows = lineage()
    expect(names(filterCollapsedRows(rows, new Set()))).toEqual(['root', 'child', 'grandchild', 'sibling'])
  })

  it('hides the whole subtree under a collapsed root, keeping the root and siblings', () => {
    const rows = lineage()
    expect(names(filterCollapsedRows(rows, new Set(['root'])))).toEqual(['root', 'sibling'])
  })

  it('hides only descendants below a collapsed middle node', () => {
    const rows = lineage()
    expect(names(filterCollapsedRows(rows, new Set(['child'])))).toEqual(['root', 'child', 'sibling'])
  })
})

describe('collectSubtree', () => {
  it('collects the parent plus every descendant, excluding unrelated siblings', () => {
    const sessions = [
      makeSession('parent'),
      makeSession('childA', 'parent'),
      makeSession('childB', 'parent'),
      makeSession('grandchild', 'childB'),
      makeSession('sibling'),
    ]
    expect(new Set(collectSubtree(sessions, 'parent'))).toEqual(
      new Set(['parent', 'childA', 'childB', 'grandchild']),
    )
  })

  it('returns just the session itself when it has no children', () => {
    const sessions = [makeSession('parent'), makeSession('child', 'parent')]
    expect(collectSubtree(sessions, 'child')).toEqual(['child'])
  })

  it('returns an empty list for an unknown session name', () => {
    expect(collectSubtree([makeSession('a')], 'missing')).toEqual([])
  })

  it('terminates on a parent cycle without looping forever', () => {
    const sessions = [
      makeSession('a', 'b'),
      makeSession('b', 'a'),
      makeSession('c', 'a'),
    ]
    // From 'a': descendants reachable are 'a','b' (cycle guarded) and 'c' (child of a).
    expect(new Set(collectSubtree(sessions, 'a'))).toEqual(new Set(['a', 'b', 'c']))
  })
})
