// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProjectList } from '../ProjectList'
import type { AttentionBadge } from '../../hooks/useAttention'

afterEach(cleanup)

function renderList(
  badgesByProject: Record<string, AttentionBadge>,
  sessionCounts: Record<string, { active: number; total: number }> = {},
  onSelect = vi.fn(),
) {
  const view = render(
    <ProjectList
      projects={[{ name: 'alpha', path: '/alpha' }]}
      activeProject="alpha"
      badgesByProject={badgesByProject}
      projectSessionCounts={sessionCounts}
      onSelect={onSelect}
      onReorder={vi.fn()}
      onRemove={vi.fn()}
      onMarkAllRead={vi.fn()}
    />,
  )
  return { ...view, onSelect }
}

describe('ProjectList — attention badge vs status counts', () => {
  it('shows the actionable badge with the tier color', () => {
    const { container } = renderList({ alpha: { count: 2, color: 'red' } })
    const badge = screen.getByText('2')
    expect(badge).toBeTruthy()
    expect((badge as HTMLElement).style.backgroundColor).toContain('--sol-red')
    expect(container).toBeTruthy()
  })

  it('renders the actionable badge SEPARATELY from the active/total status count', () => {
    renderList({ alpha: { count: 1, color: 'orange' } }, { alpha: { active: 1, total: 3 } })
    expect(screen.getByText('1')).toBeTruthy()       // attention badge
    expect(screen.getByText('1/3')).toBeTruthy()      // status count (distinct indicator)
  })

  it('shows no badge when the project has no attention', () => {
    renderList({}, { alpha: { active: 0, total: 2 } })
    expect(screen.queryByText('0')).toBeNull()
    expect(screen.getByText('0/2')).toBeTruthy()
  })
})

describe('ProjectList — projects only (worktrees moved to the Files header, §P2)', () => {
  it('renders no worktree rows under a project (the sub-list is gone)', () => {
    const { container } = renderList({}, { alpha: { active: 0, total: 0 } })
    // The worktree sub-rows used a GitBranch glyph; no worktree affordance remains.
    expect(container.querySelector('.lucide-git-branch')).toBeNull()
  })

  it('clicking the active project re-selects it instead of resetting a worktree', () => {
    const { onSelect } = renderList({}, {})
    fireEvent.click(screen.getByText('alpha'))
    // Old behavior reset the worktree on active-project click; now it just selects.
    expect(onSelect).toHaveBeenCalledWith('alpha')
  })
})

describe('ProjectList on a phone', () => {
  const names = Array.from({ length: 29 }, (_, i) => `p${i}`)
  const onSelect = vi.fn()

  // jsdom has no layout: the strip is 320 px wide, a pill 100 px.
  beforeEach(() => {
    onSelect.mockClear()
    Element.prototype.scrollIntoView = vi.fn()
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return { width: this.hasAttribute('data-room') ? 320 : 100 } as DOMRect
    })
  })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  function renderStrip(count: number, active = 'p0', badges: Record<string, AttentionBadge> = {}, counts: Record<string, { active: number; total: number }> | null = {}) {
    return render(
      <ProjectList projects={names.slice(0, count).map(name => ({ name, path: `/${name}` }))} activeProject={active} badgesByProject={badges}
        projectSessionCounts={counts} onSelect={onSelect} onReorder={vi.fn()} onRemove={vi.fn()} onMarkAllRead={vi.fn()} isMobile />,
    )
  }
  const visible = (container: HTMLElement) =>
    [...container.querySelectorAll('[data-pill]:not([data-hidden])')].map(pill => pill.querySelector('.truncate')!.textContent)

  it('has no control when all fit', () => {
    const { container } = renderStrip(9)
    expect(visible(container)).toHaveLength(9)
    expect(container.querySelector('[aria-expanded]')).toBeNull()
  })

  it('opens and closes with the control', () => {
    const { container } = renderStrip(29, 'p20')
    expect(visible(container)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p20'])
    const more = screen.getByRole('button', { name: '+21 more projects' })
    expect(more.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(more)
    expect(visible(container)).toEqual(names)
    const less = screen.getByRole('button', { name: 'Less' })
    expect(less.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(less)
    expect(visible(container)).toHaveLength(8)
  })

  it('closes when a project is selected, also the open one', () => {
    const { container } = renderStrip(29)
    fireEvent.click(screen.getByRole('button', { name: '+21 more projects' }))
    fireEvent.click(screen.getByText('p0'))
    expect(onSelect).toHaveBeenCalledWith('p0')
    expect(visible(container)).toHaveLength(8)
  })

  it('the control has the sum of the hidden badges only, in the most urgent color', () => {
    renderStrip(29, 'p20', {
      p1: { count: 7, color: 'red' }, p20: { count: 9, color: 'red' },
      p15: { count: 2, color: 'yellow' }, p28: { count: 3, color: 'orange' },
    })
    const badge = screen.getByRole('button', { name: '+21 more projects, 5 unread' }).querySelector('span')!
    expect(badge.textContent).toBe('5')
    expect(badge.style.backgroundColor).toContain('--sol-orange')
  })

  it('waits for the counts', () => {
    const { container } = renderStrip(4, 'p0', {}, null)
    expect((container.firstChild as HTMLElement).dataset.waits).toBe('true')
    cleanup()
    expect((renderStrip(4).container.firstChild as HTMLElement).dataset.waits).toBeUndefined()
  })
})

describe('ProjectList on a desktop', () => {
  const onReorder = vi.fn()
  const names = ['alpha', 'beta']
  beforeEach(() => {
    onReorder.mockClear()
    render(<ProjectList projects={names.map(name => ({ name, path: `/${name}` }))} activeProject="alpha" badgesByProject={{}} projectSessionCounts={{}}
      onSelect={vi.fn()} onReorder={onReorder} onRemove={vi.fn()} onMarkAllRead={vi.fn()} />)
  })
  const pill = (name: string) => screen.getByText(name).closest('button')!

  it('shows the number keys only while Meta is held', () => {
    fireEvent.keyDown(window, { key: 'Meta', metaKey: true })
    expect(screen.getByText('2')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Control', metaKey: true, ctrlKey: true })
    expect(screen.queryByText('2')).toBeNull()
    fireEvent.keyDown(window, { key: 'Meta', metaKey: true })
    fireEvent.keyUp(window, { key: 'Meta' })
    expect(screen.queryByText('2')).toBeNull()
  })

  it('a project that is dropped on another one takes its place', () => {
    const dataTransfer = { setData: vi.fn(), effectAllowed: '' }
    fireEvent.dragStart(pill('beta'), { dataTransfer })
    expect(dataTransfer).toMatchObject({ effectAllowed: 'move' })
    expect(dataTransfer.setData).toHaveBeenCalledWith('text/plain', 'beta')
    fireEvent.drop(pill('beta'), { dataTransfer })
    expect(onReorder).not.toHaveBeenCalled()
    fireEvent.drop(pill('alpha'), { dataTransfer })
    expect(onReorder.mock.calls).toEqual([['beta', 'alpha']])
    fireEvent.drop(pill('alpha'), { dataTransfer })
    expect(onReorder).toHaveBeenCalledTimes(1)
  })
})
