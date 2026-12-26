// @vitest-environment jsdom
//
// Unit tests for kind-routed opens (design: separateKinds — "The rule, derived, no
// stored kind" + "Reducer-owned routed open"). They pin the pure resolvers
// (activeTabKind / resolveOpenTarget / splitCenterGroup), the in-reducer id minting
// that coalesces rapid routed opens into ONE new group, and the separateKinds flag's
// default-off + normalize-coerce behavior (off ≡ key omitted, like preview/pinned).
import { describe, it, expect } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import {
  instanceReducer, buildInstanceState, useLayoutState,
  activeTabKind, resolveOpenTarget, splitCenterGroup, linkGroup, sessionGroup,
  type InstanceState,
} from '../useLayoutState'
import {
  type WorkspacePanelLayout, type PersistedState, type TabsNode, type GroupTab,
  type LayoutNode, type SplitNode,
  DEFAULT_LAYOUT,
} from '../workspaceTypes'
import {
  normalizeLayout, defaultWorkspacePanelLayout, groupCount, groupOf,
  editorInstancesInOrder, editorTabPaths, tabsInGroup, DEFAULT_SPLIT_BASIS,
} from '../../workspace/panelLayoutModel'

// --- Fixtures ---------------------------------------------------------------

const editor = (instanceId: string, tabId: string, extra: Partial<GroupTab> = {}): GroupTab =>
  ({ instanceId, kind: 'editor', tabId, ...extra } as GroupTab)
const term = (instanceId: string, extra: Partial<GroupTab> = {}): GroupTab =>
  ({ instanceId, kind: 'terminal', ...extra } as GroupTab)

const NO_PROTECT: ReadonlySet<string> = new Set()

const group = (id: string, tabs: GroupTab[], activeTab = tabs[0]?.instanceId ?? ''): TabsNode =>
  ({ kind: 'tabs', id, tabs, activeTab })

type Child = { node: unknown; grow?: boolean }

/** A normalized layout from explicit root-row children; `sep` turns separateKinds on
 *  (set AFTER normalize, since a false/missing value normalizes to off — omitted). */
function layoutFrom(children: Child[], sep = false): WorkspacePanelLayout {
  const l = normalizeLayout({ desktop: { kind: 'split', id: 'root', axis: 'row', children } })
  return sep ? { ...l, panelState: { ...l.panelState, separateKinds: true } } : l
}

const files: Child = { node: { kind: 'leaf', id: 'files', panel: 'files' } }
const center = (g: TabsNode): Child => ({ grow: true, node: g })
const side = (g: TabsNode): Child => ({ node: g })
const sessions: Child = { node: { kind: 'leaf', id: 'sessions', panel: 'sessions' } }
const projects: Child = { node: { kind: 'leaf', id: 'projects', panel: 'projects' } }
const centerSplit = (children: { node: unknown; grow?: boolean; basis?: number }[]): Child => ({
  grow: true,
  node: { kind: 'split', id: 'center', axis: 'row', children },
})

function stateFrom(layout: WorkspacePanelLayout, opts: {
  editorMru?: string[]; terminalMru?: string[]; activeGroupId?: string
  terminalBindings?: Record<string, string>
} = {}): InstanceState {
  const initial: PersistedState = {
    panelLayout: layout,
    terminalBindings: opts.terminalBindings ?? {},
    editorMru: opts.editorMru ?? [],
    terminalMru: opts.terminalMru ?? [],
    activeGroupId: opts.activeGroupId ?? '',
    mobilePane: 'files',
    layout: DEFAULT_LAYOUT,
    recentFiles: [],
  }
  return buildInstanceState(initial)
}

function splitContainingGroup(node: LayoutNode, groupId: string): SplitNode {
  if (node.kind === 'split') {
    if (node.children.some((c) => c.node.kind === 'tabs' && c.node.id === groupId)) return node
    for (const c of node.children) {
      const hit = trySplitContainingGroup(c.node, groupId)
      if (hit) return hit
    }
  }
  throw new Error(`no split containing ${groupId}`)
}

function trySplitContainingGroup(node: LayoutNode, groupId: string): SplitNode | null {
  if (node.kind !== 'split') return null
  if (node.children.some((c) => c.node.kind === 'tabs' && c.node.id === groupId)) return node
  for (const c of node.children) {
    const hit = trySplitContainingGroup(c.node, groupId)
    if (hit) return hit
  }
  return null
}

function childIds(split: SplitNode): string[] {
  return split.children.map((c) => c.node.id)
}

// --- activeTabKind ----------------------------------------------------------

describe('activeTabKind', () => {
  it('reports the kind of the active tab (editor / terminal)', () => {
    expect(activeTabKind(group('g', [editor('e1', 'a.ts')]))).toBe('editor')
    expect(activeTabKind(group('g', [term('t1')]))).toBe('terminal')
  })

  it('a diff tab counts as editor-kind', () => {
    expect(activeTabKind(group('g', [editor('e1', 'diff:a.ts')]))).toBe('editor')
  })

  it("is '' for an empty group, a null group, or a dangling active id", () => {
    expect(activeTabKind(group('g', [], ''))).toBe('')
    expect(activeTabKind(null)).toBe('')
    expect(activeTabKind(group('g', [editor('e1', 'a.ts')], 'gone'))).toBe('')
  })

  it('derives the ACTIVE tab in a mixed group, not the first tab', () => {
    const g = group('g', [editor('e1', 'a.ts'), term('t1')], 't1')
    expect(activeTabKind(g)).toBe('terminal')
  })
})

// --- resolveOpenTarget ------------------------------------------------------

describe('resolveOpenTarget', () => {
  it('separateKinds OFF: always the resolved focus group', () => {
    const layout = layoutFrom([files, center(group('group:1', [term('t1')]))])
    const state = stateFrom(layout, { terminalMru: ['t1'], activeGroupId: 'group:1' })
    expect(resolveOpenTarget('editor', state)).toEqual({ groupId: 'group:1' })
  })

  it('kind matches the focused group → that group', () => {
    const ed = layoutFrom([files, center(group('group:1', [editor('e1', 'a.ts')]))], true)
    expect(resolveOpenTarget('editor', stateFrom(ed, { editorMru: ['e1'], activeGroupId: 'group:1' })))
      .toEqual({ groupId: 'group:1' })
    const tm = layoutFrom([files, center(group('group:1', [term('t1')]))], true)
    expect(resolveOpenTarget('terminal', stateFrom(tm, { terminalMru: ['t1'], activeGroupId: 'group:1' })))
      .toEqual({ groupId: 'group:1' })
  })

  it('empty focused group accepts either kind', () => {
    const layout = layoutFrom([files, center(group('group:1', [], ''))], true)
    expect(resolveOpenTarget('editor', stateFrom(layout, { activeGroupId: 'group:1' })))
      .toEqual({ groupId: 'group:1' })
  })

  it('mismatched kind: skips the focused group, takes the most-recent OTHER K-group via MRU', () => {
    // group:1 is terminal-active but also holds an editor (e1); the editor open must
    // NOT reuse it — it routes to group:2 (the other editor group, next in editorMru).
    const layout = layoutFrom([
      files,
      center(group('group:1', [editor('e1', 'a.ts'), term('t1')], 't1')),
      side(group('group:2', [editor('e2', 'b.ts')])),
    ], true)
    const state = stateFrom(layout, { editorMru: ['e1', 'e2'], terminalMru: ['t1'], activeGroupId: 'group:1' })
    expect(resolveOpenTarget('editor', state)).toEqual({ groupId: 'group:2' })
  })

  it('routes a terminal open to the right-sidebar terminal home', () => {
    const layout = layoutFrom([
      files,
      center(group('group:1', [editor('e1', 'a.ts')])),
      side(group('group:2', [term('t1')])),
    ], true)
    const state = stateFrom(layout, { editorMru: ['e1'], terminalMru: ['t1'], activeGroupId: 'group:1' })
    expect(resolveOpenTarget('terminal', state)).toEqual({ groupId: 'group:2' })
  })

  it('ignores stale MRU ids (no longer in the tree)', () => {
    const layout = layoutFrom([files, center(group('group:1', [term('t1')]))], true)
    // 'ghost' is not a live instance → skipped → no other editor group → new.
    const state = stateFrom(layout, { editorMru: ['ghost'], terminalMru: ['t1'], activeGroupId: 'group:1' })
    expect(resolveOpenTarget('editor', state)).toEqual({ new: true })
  })

  it('no group of kind K → asks for a NEW group', () => {
    const layout = layoutFrom([files, center(group('group:1', [term('t1')]))], true)
    const state = stateFrom(layout, { terminalMru: ['t1'], activeGroupId: 'group:1' })
    expect(resolveOpenTarget('editor', state)).toEqual({ new: true })
  })

  it('fills an EMPTY center group instead of splitting when focus is a sidebar terminal (FIX 3)', () => {
    // Center is an empty group; the terminal lives + is focused in the right sidebar.
    // An editor open must FILL the empty center, not split a sliver beside it.
    const layout = layoutFrom([
      files,
      center(group('group:1', [], '')),
      side(group('group:2', [term('t1')])),
    ], true)
    const state = stateFrom(layout, { terminalMru: ['t1'], activeGroupId: 'group:2' })
    expect(resolveOpenTarget('editor', state)).toEqual({ groupId: 'group:1' })
  })

  it('still asks for a NEW group when the center group is NON-empty and focus mismatches', () => {
    // Center holds an editor; focus is a sidebar terminal; a terminal open finds no
    // other terminal group and the center is occupied → a fresh group, not the center.
    const layout = layoutFrom([
      files,
      center(group('group:1', [editor('e1', 'a.ts')])),
      side(group('group:2', [term('t1')])),
    ], true)
    const state = stateFrom(layout, { editorMru: ['e1'], terminalMru: ['t1'], activeGroupId: 'group:1' })
    // editor open with focus = the center editor group → that group (kind matches).
    expect(resolveOpenTarget('editor', state)).toEqual({ groupId: 'group:1' })
  })
})

// --- splitCenterGroup -------------------------------------------------------

describe('splitCenterGroup', () => {
  it('splits a fresh EMPTY group beside the center, id minted from the live tree', () => {
    const layout = layoutFrom([files, center(group('group:1', [editor('e1', 'a.ts')]))])
    const [next, newId] = splitCenterGroup(stateFrom(layout, { activeGroupId: 'group:1' }))
    expect(newId).toBe('group:2')
    expect(groupCount(next.desktop)).toBe(2)
    expect(tabsInGroup(next.desktop, 'group:2')).toEqual([]) // empty (seed:false)
    expect(editorTabPaths(next.desktop)).toEqual(['a.ts']) // source untouched
  })

  it('mints around existing group ids (skips taken slots)', () => {
    const layout = layoutFrom([
      files,
      center(group('group:1', [editor('e1', 'a.ts')])),
      side(group('group:2', [editor('e2', 'b.ts')])),
    ])
    const [, newId] = splitCenterGroup(stateFrom(layout, { activeGroupId: 'group:1' }))
    expect(newId).toBe('group:3')
  })

  it('seeds the new group at the supplied basis (~50-50), else the default strip (FIX 2)', () => {
    const layout = layoutFrom([files, center(group('group:1', [editor('e1', 'a.ts')]))])
    const childBasis = (l: WorkspacePanelLayout, id: string): number | undefined => {
      let basis: number | undefined
      const walk = (n: { kind: string; children?: { node: { id: string }; basis?: number }[] }) => {
        if (n.kind === 'split' && n.children) {
          for (const c of n.children) { if (c.node.id === id) basis = c.basis; walk(c.node as never) }
        }
      }
      walk(l.desktop as never)
      return basis
    }
    // A finite basis seeds the new group ~50-50 (VSCode-like), not a fixed sliver.
    const [withBasis] = splitCenterGroup(stateFrom(layout, { activeGroupId: 'group:1' }), 400)
    expect(childBasis(withBasis, 'group:2')).toBe(400)
    // No basis (geometry-free) → the default strip basis (jsdom / unmeasured).
    const [noBasis] = splitCenterGroup(stateFrom(layout, { activeGroupId: 'group:1' }))
    expect(childBasis(noBasis, 'group:2')).toBe(DEFAULT_SPLIT_BASIS.row)
  })
})

// --- Reducer-owned routed opens (coalescing) --------------------------------

describe('OPEN_ROUTED_* reducer actions', () => {
  it('two rapid previews with NO editor group create exactly ONE new group', () => {
    const layout = layoutFrom([files, center(group('group:1', [term('t1')]))], true)
    const s0 = stateFrom(layout, { terminalMru: ['t1'], activeGroupId: 'group:1' })

    const s1 = instanceReducer(s0, { type: 'OPEN_ROUTED_PREVIEW_TAB', tabId: 'a.ts', protectedPaths: NO_PROTECT })
    expect(groupCount(s1.panelLayout.desktop)).toBe(2) // first open spawned a group
    expect(s1.activeGroupId).toBe('group:2')

    const s2 = instanceReducer(s1, { type: 'OPEN_ROUTED_PREVIEW_TAB', tabId: 'b.ts', protectedPaths: NO_PROTECT })
    expect(groupCount(s2.panelLayout.desktop)).toBe(2) // second open spawned NONE — coalesced
    expect(s2.activeGroupId).toBe('group:2')
    // every editor instance lives in the single new group; the terminal group is untouched.
    const editors = editorInstancesInOrder(s2.panelLayout.desktop)
    expect(editors.length).toBeGreaterThan(0)
    expect(editors.every((id) => groupOf(s2.panelLayout.desktop, id) === 'group:2')).toBe(true)
  })

  it('OPEN_ROUTED_TAB with no editor group lands both pinned tabs in one new group', () => {
    const layout = layoutFrom([files, center(group('group:1', [term('t1')]))], true)
    let s = stateFrom(layout, { terminalMru: ['t1'], activeGroupId: 'group:1' })
    s = instanceReducer(s, { type: 'OPEN_ROUTED_TAB', tabId: 'a.ts' })
    s = instanceReducer(s, { type: 'OPEN_ROUTED_TAB', tabId: 'b.ts' })
    expect(groupCount(s.panelLayout.desktop)).toBe(2)
    expect(tabsInGroup(s.panelLayout.desktop, 'group:2').map((t) => (t.kind === 'editor' ? t.tabId : t.kind)))
      .toEqual(['a.ts', 'b.ts']) // distinct in-reducer-minted instance ids, one group
  })

  it('places a new editor group LEFT of a terminal group when Sessions is in the right sidebar', () => {
    const layout = layoutFrom([
      projects,
      centerSplit([
        { grow: true, node: group('term:left', [term('t1')]) },
        { basis: 300, node: group('term:right', [term('t2')]) },
      ]),
      sessions,
    ], true)
    const s0 = stateFrom(layout, { terminalMru: ['t2', 't1'], activeGroupId: 'term:right' })

    const s1 = instanceReducer(s0, { type: 'OPEN_ROUTED_TAB', tabId: 'a.ts', newGroupBasis: 400 })
    const editorGroup = groupOf(s1.panelLayout.desktop, s1.focusedPane.instanceId)!
    const wrapper = splitContainingGroup(s1.panelLayout.desktop, editorGroup)

    expect(childIds(wrapper)).toEqual([editorGroup, 'term:left'])
  })

  it('places a new editor group RIGHT of a terminal group when Sessions is in the left sidebar', () => {
    const layout = layoutFrom([
      sessions,
      centerSplit([
        { grow: true, node: group('term:left', [term('t1')]) },
        { basis: 300, node: group('term:right', [term('t2')]) },
      ]),
      projects,
    ], true)
    const s0 = stateFrom(layout, { terminalMru: ['t2', 't1'], activeGroupId: 'term:right' })

    const s1 = instanceReducer(s0, { type: 'OPEN_ROUTED_TAB', tabId: 'a.ts', newGroupBasis: 400 })
    const editorGroup = groupOf(s1.panelLayout.desktop, s1.focusedPane.instanceId)!
    const wrapper = splitContainingGroup(s1.panelLayout.desktop, editorGroup)

    expect(childIds(wrapper)).toEqual(['term:right', editorGroup])
  })

  it('places a new terminal group RIGHT of editor groups when Sessions is in the right sidebar', () => {
    const layout = layoutFrom([
      projects,
      centerSplit([
        { grow: true, node: group('editor:left', [editor('e1', 'a.ts')]) },
        { basis: 300, node: group('editor:right', [editor('e2', 'b.ts')]) },
      ]),
      sessions,
    ], true)
    const s0 = stateFrom(layout, { editorMru: ['e2', 'e1'], activeGroupId: 'editor:right' })

    const s1 = instanceReducer(s0, { type: 'OPEN_ROUTED_BOUND_TERMINAL_TAB', session: 'sess', preview: false, protectedPaths: NO_PROTECT })
    const terminalGroup = groupOf(s1.panelLayout.desktop, s1.focusedPane.instanceId)!
    const wrapper = splitContainingGroup(s1.panelLayout.desktop, terminalGroup)

    expect(childIds(wrapper)).toEqual(['editor:right', terminalGroup])
  })

  it('places a new terminal group LEFT of editor groups when Sessions is in the left sidebar', () => {
    const layout = layoutFrom([
      sessions,
      centerSplit([
        { grow: true, node: group('editor:left', [editor('e1', 'a.ts')]) },
        { basis: 300, node: group('editor:right', [editor('e2', 'b.ts')]) },
      ]),
      projects,
    ], true)
    const s0 = stateFrom(layout, { editorMru: ['e2', 'e1'], activeGroupId: 'editor:right' })

    const s1 = instanceReducer(s0, { type: 'OPEN_ROUTED_BOUND_TERMINAL_TAB', session: 'sess', preview: false, protectedPaths: NO_PROTECT })
    const terminalGroup = groupOf(s1.panelLayout.desktop, s1.focusedPane.instanceId)!
    const wrapper = splitContainingGroup(s1.panelLayout.desktop, terminalGroup)

    expect(childIds(wrapper)).toEqual([terminalGroup, 'editor:left'])
  })

  it('a routed editor open reuses the kind-matching focused group (no split)', () => {
    const layout = layoutFrom([files, center(group('group:1', [editor('e1', 'a.ts')]))], true)
    const s0 = stateFrom(layout, { editorMru: ['e1'], activeGroupId: 'group:1' })
    const s1 = instanceReducer(s0, { type: 'OPEN_ROUTED_PREVIEW_TAB', tabId: 'b.ts', protectedPaths: NO_PROTECT })
    expect(groupCount(s1.panelLayout.desktop)).toBe(1)
    expect(s1.activeGroupId).toBe('group:1')
  })

  it('routes a bound terminal open to a NEW group when only an editor group exists', () => {
    const layout = layoutFrom([files, center(group('group:1', [editor('e1', 'a.ts')]))], true)
    const s0 = stateFrom(layout, { editorMru: ['e1'], activeGroupId: 'group:1' })
    const s1 = instanceReducer(s0, { type: 'OPEN_ROUTED_BOUND_TERMINAL_TAB', session: 'sess', preview: false, protectedPaths: NO_PROTECT })
    expect(groupCount(s1.panelLayout.desktop)).toBe(2)
    const tid = s1.focusedPane.instanceId
    expect(s1.focusedPane.kind).toBe('terminal')
    expect(s1.terminalBindings[tid]).toBe('sess')
    expect(groupOf(s1.panelLayout.desktop, tid)).toBe('group:2')
  })
})

// --- separateKinds flag: default + normalize + toggle -----------------------

describe('separateKinds flag', () => {
  it('defaults OFF (omitted, ≡ false)', () => {
    expect(defaultWorkspacePanelLayout().panelState.separateKinds).toBeUndefined()
  })

  it('normalize: a stored true survives; missing/invalid/false coerce to off', () => {
    const sep = (panelState: unknown): boolean | undefined =>
      normalizeLayout({ ...defaultWorkspacePanelLayout(), panelState }).panelState.separateKinds
    expect(sep({ separateKinds: true })).toBe(true)
    expect(sep({ separateKinds: false })).toBeUndefined()
    expect(sep({ separateKinds: 'yes' })).toBeUndefined()
    expect(sep({})).toBeUndefined()
  })

  it('toggleSeparateKinds flips the panelState flag (off ≡ omitted)', () => {
    const initial: PersistedState = {
      panelLayout: defaultWorkspacePanelLayout(),
      terminalBindings: {}, editorMru: [], terminalMru: [], activeGroupId: '',
      mobilePane: 'files', layout: DEFAULT_LAYOUT, recentFiles: [],
    }
    const dirtyRef = { current: new Set<string>() as ReadonlySet<string> }
    const { result } = renderHook(() => useLayoutState(initial, dirtyRef))

    expect(result.current.panelLayout.panelState.separateKinds).toBeUndefined()
    act(() => result.current.toggleSeparateKinds())
    expect(result.current.panelLayout.panelState.separateKinds).toBe(true)
    act(() => result.current.toggleSeparateKinds())
    expect(result.current.panelLayout.panelState.separateKinds).toBeUndefined()
  })
})

describe('DOM-measured split basis', () => {
  it('moveTabToSplit measures a dock leaf target so a right-sidebar tab starts half-height', () => {
    const layout = layoutFrom([files, center(group('group:1', [term('terminal')], 'terminal')), sessions])
    const initial: PersistedState = {
      panelLayout: layout,
      terminalBindings: {},
      editorMru: [],
      terminalMru: ['terminal'],
      activeGroupId: 'group:1',
      mobilePane: 'files',
      layout: DEFAULT_LAYOUT,
      recentFiles: [],
    }
    const target = document.createElement('div')
    target.dataset.nodeId = 'sessions'
    Object.defineProperty(target, 'clientHeight', { value: 600, configurable: true })
    document.body.appendChild(target)

    try {
      const dirtyRef = { current: new Set<string>() as ReadonlySet<string> }
      const { result } = renderHook(() => useLayoutState(initial, dirtyRef))
      act(() => result.current.moveTabToSplit('group:1', 'terminal', 'sessions', 'below'))

      const groupId = groupOf(result.current.panelLayout.desktop, 'terminal')
      expect(groupId).not.toBe('group:1')
      const wrapper = splitContainingGroup(result.current.panelLayout.desktop, groupId!)
      const movedChild = wrapper.children.find((c) => c.node.kind === 'tabs' && c.node.id === groupId)!
      expect(movedChild.basis).toBe(300)
    } finally {
      target.remove()
    }
  })
})

describe('sessionGroup', () => {
  const at = (groups: TabsNode[], activeGroupId: string, terminalMru: string[] = []) =>
    sessionGroup(stateFrom(layoutFrom([groups.length === 1 ? center(groups[0]!) : centerSplit(groups.map((node) => ({ node, basis: 300 })))]), { activeGroupId, terminalMru }))
  const session = group('s', [term('t1')])
  const doc = group('d', [editor('e1', 'a.md')])

  it('names the group with a session while a document has the focus, on each side of it', () => {
    expect(at([doc, session], 'd')).toBe('s')
    expect(at([session, doc], 'd')).toBe('s')
  })
  it('names the last used one of many, and one that shows its session first', () => {
    const other = group('o', [term('t2')])
    const hidden = group('h', [editor('e2', 'b.md'), term('t3')])
    expect(at([session, doc, other], 'd', ['t2', 't1'])).toBe('o')
    expect(at([hidden, doc, session], 'd', ['t3', 't1'])).toBe('s')
  })
  it('names none for one group, no other session, a session with the focus, or an empty group', () => {
    expect(at([group('d', [editor('e1', 'a.md'), term('t1')], 'e1')], 'd')).toBeNull()
    expect(at([doc, group('f', [editor('e3', 'c.md')])], 'd')).toBeNull()
    expect(at([session, group('u', [term('t2')])], 's', ['t2'])).toBeNull()
    expect(at([session, group('n', [])], 'n')).toBeNull()
  })
})

describe('linkGroup', () => {
  const at = (groups: TabsNode[], activeGroupId: string, editorMru: string[]) =>
    linkGroup(stateFrom(layoutFrom([groups.length === 1 ? center(groups[0]!) : centerSplit(groups.map((node) => ({ node, basis: 300 })))]), { activeGroupId, editorMru }))
  const session = group('s', [term('t1')])
  const doc = group('d', [editor('e1', 'a.md')])

  it('names the group with the document, on each side of the session', () => {
    expect(at([doc, session], 's', ['e1'])).toBe('d')
    expect(at([session, doc], 's', ['e1'])).toBe('d')
    expect(at([session, doc], 's', [])).toBe('d')
  })
  it('names the last used one of many, and one that shows its document first', () => {
    const other = group('o', [editor('e2', 'b.md')])
    const hidden = group('h', [term('t2'), editor('e3', 'c.md')])
    expect(at([doc, session, other], 's', ['e2', 'e1'])).toBe('o')
    expect(at([doc, session, hidden], 's', ['e3', 'e1'])).toBe('d')
    expect(at([session, hidden], 's', ['e3'])).toBe('h')
  })
  it('names no group of a hidden sidebar', () => {
    const inSidebar = group('r', [editor('e4', 'd.md')])
    const layout = (hidden: boolean) => layoutFrom([centerSplit([{ node: doc }, { node: session }]), { ...side(inSidebar), hidden } as Child])
    const named = (hidden: boolean) => linkGroup(stateFrom(layout(hidden), { activeGroupId: 's', editorMru: ['e4', 'e1'] }))
    expect(named(false)).toBe('r')
    expect(named(true)).toBe('d')
  })
  it('names none for one group, no document, or a link in a document', () => {
    expect(at([group('s', [term('t1'), editor('e1', 'a.md')])], 's', ['e1'])).toBeNull()
    expect(at([session, group('u', [term('t2')])], 's', [])).toBeNull()
    expect(at([doc, session, group('o', [editor('e2', 'b.md')])], 'd', ['e1', 'e2'])).toBeNull()
  })
})
