// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TaskGraphNode } from '../TaskGraphNode'
import type { AgentLooks } from '../agentLook'
import { EMPTY_HIGHLIGHT } from '../taskGraphSelection'
import { NODE_HEIGHT, type LayoutGroup, type LayoutNode, type TaskGraphTask } from '../taskGraphModel'

afterEach(cleanup)

function node(): LayoutNode {
  return { id: 'T1', x: 0, y: 0, width: 200, height: NODE_HEIGHT, depth: 0 }
}

function task(over: Partial<TaskGraphTask> = {}): TaskGraphTask {
  return {
    id: 'T1', title: 'Build it', description: null, parent: null, depends: [],
    state: 'ready', hasChildren: false, worktree: null, blockReason: null, estimate: null, workset: 'active',
    priority: 'normal', agents: [], tags: [],
    ...over,
  }
}

function renderNode(props: { isAttentionBlocked?: boolean; isAttentionDone?: boolean; agentLooks?: AgentLooks; taskOver?: Partial<TaskGraphTask>; group?: LayoutGroup }) {
  return render(
    <svg>
      <TaskGraphNode
        node={node()}
        task={task(props.taskOver)}
        group={props.group}
        highlight={EMPTY_HIGHLIGHT}
        isSelected={false}
        isSearchMatch={false}
        agentLooks={props.agentLooks ?? null}
        isLinkedToActiveSession={false}
        isAttentionBlocked={props.isAttentionBlocked ?? false}
        isAttentionDone={props.isAttentionDone ?? false}
        isCollapsed={false}
        depCount={0}
        onClick={vi.fn()}
        onOpen={vi.fn()}
        onToggleCollapse={vi.fn()}
        onPointerEnter={vi.fn()}
        onPointerLeave={vi.fn()}
      />
    </svg>,
  )
}

describe('TaskGraphNode — estimate', () => {
  it.each(['m', 'xs'])('keeps the title clear of the estimate "%s"', (estimate) => {
    const { container } = renderNode({ taskOver: { estimate } })
    const [badge, title] = [...container.querySelectorAll('text')]
    expect(badge.textContent).toBe(estimate)
    const gap = Number(title.getAttribute('x')) - Number(badge.getAttribute('x'))
    expect(gap).toBeGreaterThanOrEqual(estimate.length * 7 + 4)
  })
})

describe('TaskGraphNode — title', () => {
  /** The text and its end; jsdom has no canvas, so a character counts 7 px. */
  const shownTitle = (title: string, group?: LayoutGroup) => {
    const { container } = renderNode({ taskOver: { title, hasChildren: !!group }, group })
    expect(container.querySelector('[data-task-id]')?.getAttribute('aria-label')).toContain(title)
    const element = container.querySelector('text')!
    const text = element.textContent!
    return { text, end: Number(element.getAttribute('x')) + text.length * 7 }
  }

  it('shows a title that fits as it is', () => {
    expect(shownTitle('Build it').text).toBe('Build it')
  })

  it('ends a long title with an ellipsis, with no space before it', () => {
    const title = 'End to end tests of the complete checkout'
    const { text: shown, end } = shownTitle(title)
    expect(shown).toMatch(/\S…$/)
    expect(title.startsWith(shown.slice(0, -1))).toBe(true)
    // The number starts at most 32 px before the right edge, and one more character does not fit.
    expect(end).toBeLessThanOrEqual(200 - 32)
    expect(end + 14).toBeGreaterThan(200 - 32 - 8)
  })

  it('gives a wide progress number more room', () => {
    const title = 'End to end tests of the complete checkout'
    const group = (done: number, total: number) => ({ id: 'T1', progress: { done, total } }) as LayoutGroup
    expect(shownTitle(title, group(1, 4)).end).toBeLessThanOrEqual(200 - 32)
    cleanup()
    expect(shownTitle(title, group(100, 123)).end).toBeLessThanOrEqual(200 - 46)
  })
})

describe('TaskGraphNode — agents', () => {
  const long = { state: 'running', title: 'End to end tests of the complete checkout', agents: ['w-tests'] } as const
  const looks: AgentLooks = new Map([['w-tests', { kind: 'waits', label: 'Needs approval', group: 'Needs you', since: 0 }]])

  it('shows the state of the agent beside a title that is too long', () => {
    const { container } = renderNode({ taskOver: { ...long, agents: [...long.agents] }, agentLooks: looks })
    expect(container.querySelector('[data-agent-mark="waits"]')).toBeTruthy()
    expect(container.querySelector('[data-task-id]')!.getAttribute('aria-label')).toMatch(/status: running, agent w-tests: Needs approval$/)
  })

  it('shows no state while the sessions are not known', () => {
    const { container } = renderNode({ taskOver: { ...long, agents: [...long.agents] } })
    expect(container.querySelector('[data-agent-mark]')).toBeNull()
  })
})

describe('TaskGraphNode — attention chips', () => {
  it('renders a blocked chip for a task_blocked in needs-you', () => {
    const { container } = renderNode({ isAttentionBlocked: true })
    const chip = container.querySelector('[data-attention="blocked"]')
    expect(chip).toBeTruthy()
    expect(chip?.querySelector('circle')?.getAttribute('fill')).toBe('var(--sol-red)')
  })

  it('renders a done chip for a task_done in ready/recent', () => {
    const { container } = renderNode({ isAttentionDone: true, taskOver: { state: 'done' } })
    const chip = container.querySelector('[data-attention="done"]')
    expect(chip).toBeTruthy()
    expect(chip?.querySelector('circle')?.getAttribute('fill')).toBe('var(--sol-green)')
  })

  it('shows no attention chip when neither flag is set', () => {
    const { container } = renderNode({})
    expect(container.querySelector('[data-attention]')).toBeNull()
  })

  it('blocked outranks done when both are set', () => {
    const { container } = renderNode({ isAttentionBlocked: true, isAttentionDone: true })
    expect(container.querySelector('[data-attention="blocked"]')).toBeTruthy()
    expect(container.querySelector('[data-attention="done"]')).toBeNull()
  })
})
