import { describe, expect, it } from 'vitest'
import { buildInstanceState, instanceReducer, type InstanceState } from '../useLayoutState'
import { normalizeLayout, relayoutToViewport, resizeSplitChild, SPLIT_HANDLE_PX } from '../../workspace/panelLayoutModel'
import type { LayoutNode, PersistedState } from '../workspaceTypes'

const [W, H] = [1704, 1000]

function start(): InstanceState {
  const leaf = (panel: string) => ({ kind: 'leaf', id: panel, panel })
  const panelLayout = normalizeLayout({
    refSize: { w: W, h: H },
    desktop: {
      kind: 'split', id: 'root', axis: 'row', children: [
        { basis: 250, node: leaf('files') },
        { grow: true, node: { kind: 'tabs', id: 'g1', tabs: [], activeTab: '' } },
        { basis: 250, node: leaf('sessions') },
      ],
    },
  })
  return buildInstanceState({ panelLayout, terminalBindings: {}, editorMru: [], terminalMru: [], activeGroupId: 'g1' } as unknown as PersistedState)
}

const split = (state: InstanceState, fromGroupId: string, newGroupId: string, side: 'right' | 'below' = 'right') =>
  instanceReducer(state, { type: 'SPLIT_GROUP', fromGroupId, side, newGroupId, seed: false, basis: 111 })

/** The width and height of each group, as the browser lays them out. */
function sizes(state: InstanceState, windowWidth = W): Record<string, [number, number]> {
  const out: Record<string, [number, number]> = {}
  const walk = (node: LayoutNode, w: number, h: number): void => {
    if (node.kind === 'tabs') out[node.id] = [Math.round(w), Math.round(h)]
    if (node.kind !== 'split') return
    const size = node.axis === 'row' ? w : h
    const grower = node.children.find(c => c.grow) ?? node.children.at(-1)!
    const fixed = node.children.filter(c => c !== grower).reduce((sum, c) => sum + c.basis!, 0)
    for (const c of node.children) {
      const own = c === grower ? size - fixed - (node.children.length - 1) * SPLIT_HANDLE_PX : c.basis!
      walk(c.node, node.axis === 'row' ? own : w, node.axis === 'row' ? h : own)
    }
  }
  walk(state.panelLayout.desktop, windowWidth, H)
  return out
}

describe('the sizes of the groups', () => {
  it('four groups in one row are equal, from whichever one the split starts', () => {
    for (const from of [['g1', 'g2', 'g3'], ['g1', 'g1', 'g1'], ['g1', 'g1', 'g2']]) {
      const state = from.reduce((s, id, i) => split(s, id, `g${i + 2}`), start())
      const widths = Object.values(sizes(state)).map(([w]) => w)
      expect(widths).toHaveLength(4)
      expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1)
    }
  })

  it('the others share the place of a closed one', () => {
    const four = split(split(split(start(), 'g1', 'g2'), 'g2', 'g3'), 'g3', 'g4')
    const { g1, g2, g3 } = sizes(instanceReducer(four, { type: 'CLOSE_GROUP', groupId: 'g4' }))
    expect([g1[0], g2[0], g3[0]]).toEqual([399, 399, 399])
  })

  it('they stay equal in a smaller window and back, also when a sidebar is at its least width', () => {
    const wide = split(split(split(start(), 'g1', 'g2'), 'g2', 'g3'), 'g3', 'g4')
    for (const w of [1440, 1280, W]) {
      const state = { ...wide, panelLayout: relayoutToViewport(wide.panelLayout, w, H) }
      const widths = Object.values(sizes(state, w)).map(([width]) => width)
      expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1)
    }
  })

  it('a column in the row counts as one, and its groups share its height', () => {
    const state = split(split(split(start(), 'g1', 'g2'), 'g2', 'g3', 'below'), 'g3', 'g4', 'below')
    expect(sizes(state)).toEqual({ g1: [599, H], g2: [599, 332], g3: [599, 332], g4: [599, 332] })
  })

  it('a divider that the user dragged keeps its place', () => {
    const two = split(start(), 'g1', 'g2')
    const dragged = instanceReducer(two, { type: 'SET_PANEL_LAYOUT', update: layout => resizeSplitChild(layout, 'split:g2', 'g2', 300) })
    const { g1, g2, g3 } = sizes(split(dragged, 'g2', 'g3'))
    expect([g1[0], g2[0] + g3[0] + SPLIT_HANDLE_PX]).toEqual([898, 300])
  })
})
