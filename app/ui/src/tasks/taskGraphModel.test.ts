import { describe, it, expect } from 'vitest'
import {
  buildTaskGraphModel,
  computeDisplayLayout,
  computeGanttLayout,
  countStates,
  normalizeTasks,
  GRAPH_PADDING,
  INDENT,
  NODE_WIDTH,
  NODE_HEIGHT,
  NODE_GAP,
  ROOT_GAP,
  DEPENDS_GUTTER,
  type RawTaskMap,
  type RawTaskEntry,
  type TaskGraphTask,
  type TaskState,
  type GraphLayout,
  type GanttLayout,
} from './taskGraphModel'
import { PX_PER_UNIT, MIN_BAR } from './taskGraphConstants'
import { buildRail } from './metadataRail'
import { computeHighlight, computeLinkedTaskIds, taskOpacity } from './taskGraphSelection'

type Workset = 'active' | 'backlog' | 'archive'

const ALL_STATES = new Set<TaskState>(['ready', 'running', 'done', 'blocked', 'cancelled'])

function entry(partial: Partial<RawTaskEntry> & { title: string }): RawTaskEntry {
  return { parent: null, depends: [], state: 'ready', ...partial }
}

/**
 * Mirror exactly what TaskGraphScreen does: filter the canonical task map by the
 * active workset set, then feed the (still-full) forest maps into the layout.
 * This is the real V1 workset filter, exercised end-to-end through the layout.
 */
function layoutFor(raw: RawTaskMap, worksets: Set<Workset>, containerWidth = 1200): GraphLayout {
  const { model } = buildTaskGraphModel(raw)
  const visibleTasks = new Map([...model.tasks].filter(([, t]) => worksets.has(t.workset)))
  return computeDisplayLayout(
    { ...model, tasks: visibleTasks },
    { collapsedTaskIds: new Set(), filters: ALL_STATES },
    containerWidth,
  )
}

function makeTask(partial: Partial<RawTaskEntry> & { title: string }, id = 'sample-task-id'): TaskGraphTask {
  const { tasks } = normalizeTasks({ [id]: entry(partial) })
  return tasks.get(id)!
}

/** Mirror of layoutFor for the Pseudo-Gantt layout (no containerWidth — leftWidth is depth-derived). */
function ganttLayoutFor(raw: RawTaskMap, worksets: Set<Workset>, filters: Set<TaskState> = ALL_STATES): GanttLayout {
  const { model } = buildTaskGraphModel(raw)
  const visibleTasks = new Map([...model.tasks].filter(([, t]) => worksets.has(t.workset)))
  return computeGanttLayout(
    { ...model, tasks: visibleTasks },
    { collapsedTaskIds: new Set(), filters },
  )
}

// --- Criterion 1: workset filter (default active+backlog; archive opt-in) -----

describe('workset filtering', () => {
  const raw: RawTaskMap = {
    a: entry({ title: 'Active task', workset: 'active' }),
    b: entry({ title: 'Backlog task', workset: 'backlog' }),
    c: entry({ title: 'Archived task', workset: 'archive' }),
  }

  it('default active+backlog shows active and backlog, hides archive', () => {
    const layout = layoutFor(raw, new Set(['active', 'backlog']))
    expect(layout.nodes.has('a')).toBe(true)
    expect(layout.nodes.has('b')).toBe(true)
    expect(layout.nodes.has('c')).toBe(false)
  })

  it('archive becomes visible only when the archive workset is enabled', () => {
    const withArchive = layoutFor(raw, new Set(['active', 'backlog', 'archive']))
    expect(withArchive.nodes.has('c')).toBe(true)

    // And it can be viewed in isolation
    const archiveOnly = layoutFor(raw, new Set(['archive']))
    expect(archiveOnly.nodes.has('c')).toBe(true)
    expect(archiveOnly.nodes.has('a')).toBe(false)
    expect(archiveOnly.nodes.has('b')).toBe(false)
  })

  it('orders same-level nodes by workset: active, then backlog, then archive', () => {
    const layout = layoutFor({
      backlog: entry({ title: 'A backlog task', workset: 'backlog' }),
      archive: entry({ title: 'B archived task', workset: 'archive' }),
      active: entry({ title: 'Z active task', workset: 'active' }),
    }, new Set(['active', 'backlog', 'archive']))

    expect(layout.visibleOrder).toEqual(['active', 'backlog', 'archive'])
  })

  it('adds subtle section headers before visible non-active root sections', () => {
    const layout = layoutFor(raw, new Set(['active', 'backlog', 'archive']))
    expect(layout.sections.map(s => [s.workset, s.label])).toEqual([
      ['backlog', 'Backlog'],
      ['archive', 'Archive'],
    ])

    const activeY = layout.nodes.get('a')!.y
    const backlogY = layout.nodes.get('b')!.y
    const archiveY = layout.nodes.get('c')!.y
    expect(layout.sections[0].y).toBeGreaterThan(activeY)
    expect(layout.sections[0].y).toBeLessThan(backlogY)
    expect(layout.sections[1].y).toBeGreaterThan(backlogY)
    expect(layout.sections[1].y).toBeLessThan(archiveY)
  })
})

// --- Criterion 2: vertical stacked root sections -----------------------------

describe('stacked layout — vertical roots, indented children, width-driven rows', () => {
  const raw: RawTaskMap = {
    r1: entry({ title: 'Root one' }),
    r2: entry({ title: 'Root two' }),
    r3: entry({ title: 'Root three' }),
    c1: entry({ title: 'Child of root one', parent: 'r1' }),
  }

  it('stacks roots top-to-bottom sharing one left edge (not side by side)', () => {
    const layout = layoutFor(raw, new Set(['active']), 1200)
    const roots = ['r1', 'r2', 'r3'].map(id => layout.nodes.get(id)!)
    expect(roots.every(Boolean)).toBe(true)

    // All roots share the same left edge — no horizontal spread between sections.
    const distinctX = new Set(roots.map(n => n.x))
    expect(distinctX).toEqual(new Set([GRAPH_PADDING]))

    // Every root sits at a distinct y — they stack vertically (sibling order may
    // differ from id order, so assert distinct/increasing on the sorted y set).
    const ys = roots.map(n => n.y).sort((a, b) => a - b)
    expect(new Set(ys).size).toBe(3)
    expect(ys[0]).toBeLessThan(ys[1])
    expect(ys[1]).toBeLessThan(ys[2])
  })

  it('indents children by parent and places them below the parent', () => {
    const layout = layoutFor(raw, new Set(['active']), 1200)
    const r1 = layout.nodes.get('r1')!
    const c1 = layout.nodes.get('c1')!
    expect(c1.x).toBe(r1.x + INDENT)
    expect(c1.y).toBeGreaterThan(r1.y)
  })

  it('lets row width fill the container (width-driven), with a NODE_WIDTH floor when narrow', () => {
    const wide = layoutFor(raw, new Set(['active']), 1200)
    const rightEdge = 1200 - GRAPH_PADDING - DEPENDS_GUTTER
    expect(wide.nodes.get('r1')!.width).toBe(rightEdge - GRAPH_PADDING)
    expect(wide.nodes.get('r1')!.width).toBeGreaterThan(NODE_WIDTH)

    // Narrow container clamps to the minimum card width.
    const narrow = layoutFor(raw, new Set(['active']), 200)
    expect(narrow.nodes.get('r1')!.width).toBe(NODE_WIDTH)
  })
})

// --- Criterion 3: only real `depends` edges render ---------------------------

it('counts the tasks of the shown worksets by state, without the groups', () => {
  const { model } = buildTaskGraphModel({
    g: entry({ title: 'G', state: 'running' }),
    a: entry({ title: 'A', parent: 'g', state: 'running' }),
    b: entry({ title: 'B', parent: 'g' }),
    old: entry({ title: 'Old', state: 'done', workset: 'archive' }),
  })
  expect(countStates(model.tasks, new Set(['active', 'backlog']))).toEqual({ ready: 1, running: 1, done: 0, blocked: 0, cancelled: 0 })
  expect(countStates(model.tasks, new Set(['archive'])).done).toBe(1)
})

describe('stacked layout — order and distance of the roots', () => {
  it('puts the blocked and the running tasks before the ready ones', () => {
    const layout = layoutFor({
      a: entry({ title: 'A' }),
      b: entry({ title: 'B', state: 'done' }),
      c: entry({ title: 'C', state: 'running' }),
      d: entry({ title: 'D', state: 'blocked' }),
    }, new Set(['active']))
    expect(layout.visibleOrder).toEqual(['d', 'c', 'a', 'b'])
  })

  it('keeps single rows close, and a group and a section apart', () => {
    const { nodes, sections } = layoutFor({
      g: entry({ title: 'Group' }),
      g1: entry({ title: 'Child', parent: 'g' }),
      s: entry({ title: 'Single one' }),
      t: entry({ title: 'Single two' }),
      later: entry({ title: 'Later', workset: 'backlog' }),
    }, new Set(['active', 'backlog']))
    const gap = (above: string, y: number) => y - nodes.get(above)!.y - NODE_HEIGHT
    expect(gap('g1', nodes.get('s')!.y)).toBe(ROOT_GAP)
    expect(gap('s', nodes.get('t')!.y)).toBe(NODE_GAP)
    expect(gap('t', sections[0].y)).toBe(ROOT_GAP)
  })
})

it('a group stays in its place when it opens', () => {
  const { model } = buildTaskGraphModel({
    g: entry({ title: 'G' }), g1: entry({ title: 'G1', parent: 'g' }),
    h: entry({ title: 'H' }), h1: entry({ title: 'H1', parent: 'h' }),
  })
  const y = (collapsed: string[]) =>
    computeDisplayLayout(model, { collapsedTaskIds: new Set(collapsed), filters: ALL_STATES }, 1200).nodes.get('h')!.y
  expect(y(['g'])).toBe(y(['g', 'h']))
})

describe('edges — only real dependency relationships, never structural ones', () => {
  it('renders exactly one edge for a single depends, none for parent/sibling links', () => {
    const raw: RawTaskMap = {
      P: entry({ title: 'Parent' }),
      C1: entry({ title: 'Child one', parent: 'P' }),
      C2: entry({ title: 'Child two', parent: 'P', depends: ['C1'] }),
    }
    const layout = layoutFor(raw, new Set(['active']))
    expect(layout.edges).toHaveLength(1)
    expect(layout.edges[0].sourceId).toBe('C1')
    expect(layout.edges[0].targetId).toBe('C2')
  })

  it('produces no edges from parent, priority, workset, state, or tag differences', () => {
    const raw: RawTaskMap = {
      P: entry({ title: 'Parent', priority: 'critical' }),
      C1: entry({ title: 'Child one', parent: 'P', priority: 'high', state: 'done', tags: ['x'] }),
      C2: entry({ title: 'Child two', parent: 'P', priority: 'low', state: 'running', tags: ['y'] }),
      Q: entry({ title: 'Lonely root', priority: 'high', tags: ['z'] }),
    }
    const layout = layoutFor(raw, new Set(['active']))
    expect(layout.edges).toHaveLength(0)
  })
})

// --- Criterion 4a: title kept in full (single-line render clips, data is whole) ---

it('a group whose tasks all ended is done as long as one is done', () => {
  const group = (...states: TaskState[]) => buildTaskGraphModel({
    g: entry({ title: 'G' }),
    ...Object.fromEntries(states.map((state, i) => [`t${i}`, entry({ title: `T${i}`, parent: 'g', state })])),
  }).model.aggregateStateByTask.get('g')
  expect(group('done', 'cancelled')).toBe('done')
  expect(group('cancelled', 'cancelled')).toBe('cancelled')
  expect(group('done', 'ready')).toBe('ready')
})

describe('title', () => {
  it('preserves the full untruncated title for hover/select/detail access', () => {
    const long = 'Iterate providers in install and doctor without changing the doctor schema at all'
    const { tasks } = normalizeTasks({ t: entry({ title: long }) })
    expect(tasks.get('t')!.title).toBe(long)
  })
})

// --- Criterion 4b: metadata rail collapses width-driven ----------------------

describe('agents normalization', () => {
  it('upgrades a legacy agent string to an agents list', () => {
    const { tasks } = normalizeTasks({ t: entry({ title: 'T', agent: 'claude' }) })
    expect(tasks.get('t')!.agents).toEqual(['claude'])
  })

  it('prefers agents over a legacy agent and trims, dedupes, and drops empties', () => {
    const { tasks } = normalizeTasks({
      t: entry({ title: 'T', agent: 'old', agents: [' claude ', 'claude', '', 'codex'] }),
    })
    expect(tasks.get('t')!.agents).toEqual(['claude', 'codex'])
  })

  it('honors an explicit empty agents array over a stale legacy agent', () => {
    const { tasks } = normalizeTasks({ t: entry({ title: 'T', agent: 'old', agents: [] }) })
    expect(tasks.get('t')!.agents).toEqual([])
  })

  it('defaults to an empty agents list when neither field is present', () => {
    const { tasks } = normalizeTasks({ t: entry({ title: 'T' }) })
    expect(tasks.get('t')!.agents).toEqual([])
  })
})

describe('metadata rail — width-driven collapse (buildRail)', () => {
  const task = makeTask({ title: 'X', priority: 'high', workset: 'backlog', agent: 'claude' }, 'long-task-id')

  it('shows id, agent, and priority, but not the workset badge', () => {
    const rail = buildRail(task, 0, 1000)
    expect(rail.map(i => i.key)).toEqual(['id', 'agent:claude', 'priority'])
    // Right-aligned: the last badge ends exactly at the right bound.
    const last = rail[rail.length - 1]
    expect(last.x + last.width).toBe(1000)
  })

  it('drops fields from the low-priority end as the row narrows, through every intermediate prefix', () => {
    // Field badge widths for this task (railItemWidth = ceil(len*6.3) + 10):
    //   id 'long-task-id'(12)=86, agent 'claude'(6)=48, priority 'high'(4)=36
    // Cumulative thresholds (first item has no leading gap; RAIL_GAP=5):
    //   agent 48 | +priority 89 | +id 180
    // Each width below lands squarely inside one band so the exact prefix is asserted.
    expect(buildRail(task, 0, 200).map(i => i.key)).toEqual(['id', 'agent:claude', 'priority'])
    expect(buildRail(task, 0, 160).map(i => i.key)).toEqual(['agent:claude', 'priority'])
    expect(buildRail(task, 0, 80).map(i => i.key)).toEqual(['agent:claude'])
    expect(buildRail(task, 0, 30).map(i => i.key)).toEqual([])
  })

  it('shows the state of each agent, and one mark of the most urgent where the names have no room', () => {
    const two = makeTask({ title: 'X', state: 'running', agents: ['w-a', 'w-b', 'w-c'] }, 'id')
    const looks = new Map([['w-a', { kind: 'works', label: 'Working', group: 'Working', since: 0 }], ['w-b', { kind: 'waits', label: 'Needs approval', group: 'Needs you', since: 0 }]] as const)
    const marks = (right: number, task = two) => buildRail(task, 0, right, looks).map(i => i.mark)
    expect(marks(1000)).toEqual([undefined, 'works', 'waits', 'gone'])
    expect(buildRail(two, 0, 20, looks)).toMatchObject([{ text: '', mark: 'waits' }])
    expect(marks(1000, { ...two, state: 'done' })).toEqual([undefined, undefined, undefined, undefined])
  })

  it('hides default-valued fields (normal priority, no agent)', () => {
    const plain = makeTask({ title: 'X', priority: 'normal', workset: 'active' }, 'plain-id')
    expect(buildRail(plain, 0, 1000).map(i => i.key)).toEqual(['id'])
  })

  it('does not render archive as a workset badge either', () => {
    const archived = makeTask({ title: 'X', priority: 'normal', workset: 'archive' }, 'archived-id')
    expect(buildRail(archived, 0, 1000).map(i => i.key)).toEqual(['id'])
  })

  it('shows the full id when the row is wide instead of a fixed-width truncation', () => {
    // Regression: a long id used to be hard-capped at 16 chars, so it showed an
    // ellipsis even on very wide rows. It must now render in full when it fits.
    const longId = 'workspace-state-toolbar' // 23 chars, well over the old 16 cap
    const wide = makeTask({ title: 'X', priority: 'normal', workset: 'active' }, longId)
    const rail = buildRail(wide, 0, 1000)
    expect(rail.map(i => i.key)).toEqual(['id'])
    expect(rail[0].text).toBe(longId)        // full id, no ellipsis
    expect(rail[0].text).not.toContain('…')
    expect(rail[0].x + rail[0].width).toBe(1000) // still right-aligned to the bound
  })

  it('drops a badge entirely rather than truncating it when it cannot fully fit', () => {
    // Tags are all-or-nothing: a field shows its full text or is dropped. No ellipsis.
    const longId = 'workspace-state-toolbar' // full badge width ~155
    const task = makeTask({ title: 'X', priority: 'normal', workset: 'active' }, longId)
    expect(buildRail(task, 0, 90)).toEqual([])   // id cannot fit in full → no rail
    expect(buildRail(task, 0, 20)).toEqual([])   // far too narrow → no rail
    const ok = buildRail(task, 0, 1000)
    expect(ok.map(i => i.key)).toEqual(['id'])   // fits in full when there is room
    expect(ok[0].text).toBe(longId)
  })
})

// --- Pseudo-Gantt layout — computeGanttLayout --------------------------------

describe('gantt layout — bars + ruler from the schedule', () => {
  it('positions bars at start·PX with duration·PX width, ruler over 0..ceil(makespan)', () => {
    const raw: RawTaskMap = {
      A: entry({ title: 'A', estimate: 's' }),                 // dur 2 → [0,2)
      B: entry({ title: 'B', depends: ['A'], estimate: 'l' }), // dur 5 → [2,7)
    }
    const layout = ganttLayoutFor(raw, new Set(['active']))

    const a = layout.bars.get('A')!
    const b = layout.bars.get('B')!
    expect(a.x).toBe(0)
    expect(a.width).toBe(2 * PX_PER_UNIT)
    expect(b.x).toBe(2 * PX_PER_UNIT)          // starts when A finishes
    expect(b.width).toBe(5 * PX_PER_UNIT)
    // bar y tracks the row's left-pane y
    expect(a.y).toBe(layout.nodes.get('A')!.y)

    // makespan 7 → ticks 0..7 at unit·PX
    expect(layout.ruler.ticks.map(t => t.label)).toEqual(['0', '1', '2', '3', '4', '5', '6', '7'])
    expect(layout.ruler.ticks[3].x).toBe(3 * PX_PER_UNIT)
    expect(layout.timeWidth).toBeGreaterThan(7 * PX_PER_UNIT)
  })

  it('never renders a bar narrower than the MIN_BAR floor', () => {
    const raw: RawTaskMap = { A: entry({ title: 'A', estimate: 'xs' }) } // smallest duration
    const layout = ganttLayoutFor(raw, new Set(['active']))
    for (const bar of layout.bars.values()) {
      expect(bar.width).toBeGreaterThanOrEqual(MIN_BAR)
    }
    // The 1-unit bar still renders at its true duration·PX (floor does not inflate it).
    expect(layout.bars.get('A')!.width).toBe(Math.max(MIN_BAR, 1 * PX_PER_UNIT))
  })
})

describe('gantt layout — leftWidth grows with depth (no clip)', () => {
  it('widens the frozen column for the deepest visible row so cards never clip', () => {
    const shallow = ganttLayoutFor({ r: entry({ title: 'r' }) }, new Set(['active']))
    const deep = ganttLayoutFor(
      {
        a: entry({ title: 'a' }),
        b: entry({ title: 'b', parent: 'a' }),
        c: entry({ title: 'c', parent: 'b' }),
        d: entry({ title: 'd', parent: 'c' }),
      },
      new Set(['active']),
    )

    expect(deep.leftWidth).toBeGreaterThan(shallow.leftWidth)

    // Deepest card's natural right edge fits inside leftWidth — no clipping.
    const d = deep.nodes.get('d')!
    expect(d.x + NODE_WIDTH).toBeLessThanOrEqual(deep.leftWidth)

    // Every card shares the one column right edge (rightEdge === leftWidth).
    for (const node of deep.nodes.values()) {
      expect(node.x + node.width).toBe(deep.leftWidth)
    }
    expect(deep.bounds.width).toBe(deep.leftWidth)
  })
})

describe('gantt layout — finish-to-start dependency edges', () => {
  it('routes left→right as cubic paths and always populates originalEdgeIds', () => {
    const raw: RawTaskMap = {
      A: entry({ title: 'A', estimate: 's' }),
      B: entry({ title: 'B', depends: ['A'], estimate: 'm' }),
    }
    const layout = ganttLayoutFor(raw, new Set(['active']))

    expect(layout.edges).toHaveLength(1)
    const e = layout.edges[0]
    expect(e.sourceId).toBe('A')
    expect(e.targetId).toBe('B')
    expect(e.count).toBe(1)
    expect(e.originalEdgeIds).toEqual(['A->B']) // populated even at count===1
    expect(e.path.startsWith('M ')).toBe(true)
    expect(e.path).toContain(' C ')             // cubic

    // Finish-to-start: source bar's right edge is left of (or at) the target bar's start.
    const a = layout.bars.get('A')!
    const b = layout.bars.get('B')!
    expect(a.x + a.width).toBeLessThanOrEqual(b.x)
  })

  it('emits only real depends edges, never the CPM effective-predecessor edges', () => {
    // T depends on a GROUP. The schedule expands G→{G1,G2} internally, but the only
    // rendered edge is the real G→T (resolved to the visible group anchor).
    const raw: RawTaskMap = {
      G: entry({ title: 'G' }),
      G1: entry({ title: 'G1', parent: 'G', estimate: 's' }),
      G2: entry({ title: 'G2', parent: 'G', estimate: 'm' }),
      T: entry({ title: 'T', depends: ['G'], estimate: 's' }),
    }
    const layout = ganttLayoutFor(raw, new Set(['active']))

    expect(layout.edges).toHaveLength(1)
    expect(layout.edges[0].sourceId).toBe('G')
    expect(layout.edges[0].targetId).toBe('T')
    expect(layout.edges[0].originalEdgeIds).toEqual(['G->T'])

    // Group summary bar spans its scheduled leaves; T starts when the group finishes.
    const g = layout.bars.get('G')!
    expect(g.isSummary).toBe(true)
    expect(layout.bars.get('T')!.x).toBe(g.x + g.width)
  })

  it('does not resurface a STATE-filtered-out predecessor as an edge (view-local)', () => {
    // T depends on A. A and C are leaves under group P. Filtering out A's state leaves P
    // visible (via C) with a summary bar — but A is no longer in the schedule set S, so the
    // A→T dependency was dropped from the schedule and must NOT render through P.
    const raw: RawTaskMap = {
      P: entry({ title: 'P' }),
      A: entry({ title: 'A', parent: 'P', state: 'done', estimate: 's' }),
      C: entry({ title: 'C', parent: 'P', state: 'ready', estimate: 's' }),
      T: entry({ title: 'T', state: 'ready', depends: ['A'], estimate: 's' }),
    }
    // With every state visible, A is scheduled and the real edge renders (A→T).
    const all = ganttLayoutFor(raw, new Set(['active']))
    expect(all.edges).toHaveLength(1)
    expect(all.edges[0].sourceId).toBe('A')
    expect(all.edges[0].targetId).toBe('T')

    // Filtering 'done' out removes A from S → no bar for A → no resurrected P→T edge.
    const filtered = ganttLayoutFor(raw, new Set(['active']), new Set<TaskState>(['ready']))
    expect(filtered.bars.has('A')).toBe(false)
    expect(filtered.edges).toHaveLength(0)
  })

  it('omits right-to-left back-edges from a depends cycle (no negative bezier coords)', () => {
    // A↔B mutual depends. One arc is forward (sx ≤ tx), the reverse is a back-edge whose
    // FS routing would need negative control coords — it must be omitted, not emitted.
    const raw: RawTaskMap = {
      A: entry({ title: 'A', depends: ['B'], estimate: 's' }),
      B: entry({ title: 'B', depends: ['A'], estimate: 's' }),
    }
    const layout = ganttLayoutFor(raw, new Set(['active']))

    // Same cubic shape TaskGraphEdges.getEdgeMidpoint parses — strictly non-negative coords.
    const cubic = /^M\s+([\d.]+),([\d.]+)\s+C\s+([\d.]+),([\d.]+)\s+([\d.]+),([\d.]+)\s+([\d.]+),([\d.]+)$/
    expect(layout.edges.length).toBeGreaterThan(0)
    for (const e of layout.edges) {
      const m = e.path.match(cubic)
      expect(m).not.toBeNull()
      const nums = m!.slice(1).map(Number)
      expect(nums.every(n => n >= 0)).toBe(true)  // no negative control coords
      expect(nums[0]).toBeLessThanOrEqual(nums[6]) // left→right: start x ≤ end x
    }
    // The reverse (right-to-left) arc B→A is gone; the forward arc A→B remains.
    expect(layout.edges.some(e => e.sourceId === 'B' && e.targetId === 'A')).toBe(false)
  })
})

describe('gantt layout — effective-cycle bars', () => {
  it('flags cycle tasks on the bar (cycle:true) and never marks them critical', () => {
    // A↔B mutual depends → an effective cycle; both bars carry cycle and stay non-critical.
    const raw: RawTaskMap = {
      A: entry({ title: 'A', depends: ['B'], estimate: 's' }),
      B: entry({ title: 'B', depends: ['A'], estimate: 's' }),
    }
    const layout = ganttLayoutFor(raw, new Set(['active']))

    for (const id of ['A', 'B']) {
      const bar = layout.bars.get(id)!
      expect(bar.cycle).toBe(true)
      expect(bar.critical).toBe(false)
    }
  })
})

describe('gantt layout — extends GraphLayout', () => {
  it('carries nodes/groups/edges/visibleOrder/visibleChildrenByTask/bounds', () => {
    const raw: RawTaskMap = {
      P: entry({ title: 'P' }),
      C1: entry({ title: 'C1', parent: 'P' }),
      C2: entry({ title: 'C2', parent: 'P', depends: ['C1'] }),
    }
    const layout = ganttLayoutFor(raw, new Set(['active']))

    // GraphLayout fields keep selection/keyboard/search/collapse working unchanged.
    expect(layout.nodes.has('P')).toBe(true)
    expect(layout.visibleOrder).toContain('P')
    expect(layout.visibleChildrenByTask.get('P')).toEqual(expect.arrayContaining(['C1', 'C2']))
    expect(layout.groups.some(g => g.id === 'P')).toBe(true)

    // Gantt-specific additions.
    expect(layout.bars instanceof Map).toBe(true)
    expect(layout.ruler.ticks.length).toBeGreaterThan(0)
    expect(layout.bounds.width).toBe(layout.leftWidth)
    expect(layout.timeWidth).toBeGreaterThan(0)
  })
})

describe('gantt layout — critical-path flags propagate to the bars', () => {
  it('marks the converging critical chain and leaves the slack branch unmarked', () => {
    // A (m=3) and B (s=2) both feed C (m=3). The long branch A→C is critical
    // (slack 0); B carries 1 unit of slack. Criticality must reach the bars.
    const raw: RawTaskMap = {
      a: entry({ title: 'A', estimate: 'm' }),
      b: entry({ title: 'B', estimate: 's' }),
      c: entry({ title: 'C', depends: ['a', 'b'], estimate: 'm' }),
    }
    const layout = ganttLayoutFor(raw, new Set(['active']))

    expect(layout.bars.get('a')!.critical).toBe(true)
    expect(layout.bars.get('c')!.critical).toBe(true)
    expect(layout.bars.get('b')!.critical).toBe(false)

    // Integer-exact: the critical bars abut edge-to-edge (zero slack gap), while the
    // slack branch ends short of the converging successor's start.
    const a = layout.bars.get('a')!
    const b = layout.bars.get('b')!
    const c = layout.bars.get('c')!
    expect(a.x + a.width).toBe(c.x)
    expect(b.x + b.width).toBeLessThan(c.x)
  })
})

// --- Terminal→task linked highlight: visible tasks whose agents include the active session ---

describe('computeLinkedTaskIds', () => {
  const tasks = normalizeTasks({
    a: entry({ title: 'A', agents: ['w-1', 'w-2'] }),
    b: entry({ title: 'B', agents: ['w-2'] }),
    c: entry({ title: 'C' }),
  }).tasks

  it('returns every task whose agents include the active session', () => {
    expect(computeLinkedTaskIds(tasks, 'w-2')).toEqual(new Set(['a', 'b']))
    expect(computeLinkedTaskIds(tasks, 'w-1')).toEqual(new Set(['a']))
  })

  it('returns an empty set for no active session or an unmatched handle', () => {
    expect(computeLinkedTaskIds(tasks, null).size).toBe(0)
    expect(computeLinkedTaskIds(tasks, undefined).size).toBe(0)
    expect(computeLinkedTaskIds(tasks, '').size).toBe(0)
    expect(computeLinkedTaskIds(tasks, 'w-404').size).toBe(0)
  })
})

describe('the rows and edges around a folded group', () => {
  const raw: RawTaskMap = {
    P: entry({ title: 'P' }),
    P1: entry({ title: 'P1', parent: 'P', estimate: 's' }),
    P2: entry({ title: 'P2', parent: 'P', estimate: 's', depends: ['P1'] }),
    Q: entry({ title: 'Q', depends: ['P1', 'P2'], estimate: 'l' }),
    R: entry({ title: 'R', depends: ['P2'] }),
  }
  const model = buildTaskGraphModel(raw).model
  const folded = { collapsedTaskIds: new Set(['P']), filters: ALL_STATES }

  it('one edge stands for all the dependencies between two rows, and none for those inside the group', () => {
    const edges = computeDisplayLayout(model, folded).edges.map(({ id, count, originalEdgeIds }) => ({ id, count, originalEdgeIds }))
    expect(edges).toEqual([
      { id: 'P->Q', count: 2, originalEdgeIds: ['P1->Q', 'P2->Q'] },
      { id: 'P->R', count: 1, originalEdgeIds: undefined },
    ])
  })

  it('an edge is of a cycle when one of its dependencies is', () => {
    const cyclic = buildTaskGraphModel({ ...raw, P1: { ...raw.P1, depends: ['Q'] }, P0: entry({ title: 'P0', parent: 'P' }), Q: { ...raw.Q, depends: ['P1', 'P0'] } }).model
    expect(computeDisplayLayout(cyclic, folded).edges.find(e => e.id === 'P->Q')).toMatchObject({ count: 2, isCycle: true })
  })

  it('the guide of a group goes to the middle of its last child, and the rows keep their distance', () => {
    const { nodes, groups } = computeDisplayLayout(model, { ...folded, collapsedTaskIds: new Set() })
    const [p, p1, p2] = ['P', 'P1', 'P2'].map(id => nodes.get(id)!.y)
    expect([p1 - p, p2 - p1]).toEqual([NODE_HEIGHT + NODE_GAP, NODE_HEIGHT + NODE_GAP])
    expect(groups).toMatchObject([{ id: 'P', guideY1: p + NODE_HEIGHT, guideY2: p2 + NODE_HEIGHT / 2 }])
  })

  it('has no size when the filters hide all rows', () => {
    const none = { ...folded, filters: new Set<TaskState>() }
    expect(computeDisplayLayout(model, none, 900).bounds).toEqual({ width: 0, height: 0 })
    expect(computeGanttLayout(model, none)).toMatchObject({ bounds: { width: 0, height: 0 }, timeWidth: 0, ruler: { ticks: [] } })
  })

  it.each([
    ['P2', ['P1->T1', 'P1->T2']],
    ['T1', ['P1->T2']],
  ])('Gantt counts no dependency of %s in the edge of a group when the state filter hides it', (done, expected) => {
    const hidden = Object.fromEntries(Object.entries({
      P: entry({ title: 'P' }),
      P1: entry({ title: 'P1', parent: 'P', estimate: 'xs' }),
      P2: entry({ title: 'P2', parent: 'P', estimate: 'xs' }),
      T: entry({ title: 'T', depends: [] }),
      T1: entry({ title: 'T1', parent: 'T', depends: ['P1', 'P2'] }),
      T2: entry({ title: 'T2', parent: 'T', depends: ['P1'] }),
    }).map(([id, task]) => [id, { ...task, state: id === done ? 'done' : 'ready' }])) as RawTaskMap
    const view = { collapsedTaskIds: new Set(['P', 'T']), filters: new Set<TaskState>(['ready']) }
    expect(computeGanttLayout(buildTaskGraphModel(hidden).model, view).edges.map(e => e.originalEdgeIds)).toEqual([expected])
  })
})

describe('computeHighlight', () => {
  const { model } = buildTaskGraphModel({
    a: entry({ title: 'A' }),
    b: entry({ title: 'B', depends: ['a'] }),
    G: entry({ title: 'G' }),
    c: entry({ title: 'C', parent: 'G', depends: ['b'] }),
    d: entry({ title: 'D', depends: ['c'] }),
    x: entry({ title: 'X' }),
    y: entry({ title: 'Y', depends: ['x'] }),
  })

  it('has all that a task needs or that needs it, and marks its own edges', () => {
    const { upstreamTaskIds, downstreamTaskIds, activeEdgeIds, directEdgeIds } = computeHighlight('b', model)
    expect([upstreamTaskIds, downstreamTaskIds]).toEqual([new Set(['a']), new Set(['c', 'd'])])
    expect(activeEdgeIds).toEqual(new Set(['a->b', 'b->c', 'c->d']))
    expect(directEdgeIds).toEqual(new Set(['a->b', 'b->c']))
  })

  it('dims by the distance to the selected task', () => {
    expect(['b', 'a', 'c', 'd', 'x'].map(id => taskOpacity(id, computeHighlight('b', model)))).toEqual([1, 1, 1, 0.55, 0.22])
    expect(taskOpacity('x', computeHighlight(null, model))).toBe(1)
  })

  it('of a group has the edges of what is in it', () => {
    const { upstreamTaskIds, downstreamTaskIds, activeEdgeIds } = computeHighlight('G', model)
    expect([upstreamTaskIds, downstreamTaskIds]).toEqual([new Set(['b']), new Set(['d'])])
    expect(activeEdgeIds).toEqual(new Set(['b->c', 'c->d']))
  })
})
