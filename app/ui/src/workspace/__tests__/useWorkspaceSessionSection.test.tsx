// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWorkspaceSessionSection } from '../useWorkspaceSessionSection'
import { setSessionTab } from '../sessionTab'
import type { SessionWait } from '../sessionGroups'
import type { AgentSession, HistorySession } from '../../types'

function makeSession(name: string, status: AgentSession['status'], parentSession?: string): AgentSession {
  return {
    name,
    provider: 'codex',
    status,
    project: 'test',
    summary: '',
    parentSession,
  }
}

function makeSessionsMgr(sessions: AgentSession[], loaded = true) {
  return {
    loaded,
    orderedSessions: sessions,
    projectSessions: sessions,
    renaming: new Map<string, string>(),
    pinnedSet: new Set<string>(),
    getSessionBadge: () => null,
    getSessionWait: () => undefined,
    killSession: vi.fn<() => Promise<void>>(),
    handleNewSession: vi.fn<() => Promise<void>>(),
    followStart: vi.fn(async () => true),
    handleContinueSession: vi.fn<() => Promise<void>>(),
    handleRenameSession: vi.fn<() => Promise<boolean>>(),
    togglePin: vi.fn<(name: string) => void>(),
    handlePinnedReorder: vi.fn<(from: string, to: string) => void>(),
    markSubtreeRead: vi.fn<() => Promise<void>>(),
  }
}

beforeEach(() => { cleanup(); setSessionTab('live') })

function Harness({ sessions, loaded, waits = {}, pins = [], history = [], refreshHistory = vi.fn<() => Promise<void>>(), followStart = vi.fn(async () => true), killSession = vi.fn<() => Promise<void>>() }: { sessions: AgentSession[]; loaded?: boolean; waits?: Record<string, SessionWait>; pins?: string[]; history?: HistorySession[]; refreshHistory?: () => Promise<void>; followStart?: (name: string) => Promise<boolean>; killSession?: (row: AgentSession) => Promise<void> }) {
  const { sessionsActions, sessionsSearch, sessionsBody } = useWorkspaceSessionSection({
    sessionsMgr: { ...makeSessionsMgr(sessions, loaded), getSessionWait: (name: string) => waits[name], pinnedSet: new Set(pins), followStart, killSession },
    shownSessions: new Set<string>(),
    focusedSession: '',
    isMobile: false,
    isTouch: false,
    history: { data: history, loading: false, refresh: refreshHistory },
    projectName: 'test',
    clickSession: vi.fn<(name: string) => void>(),
    openRow: vi.fn<() => void>(),
    showChangesOf: vi.fn<() => void>(),
    refreshSessions: vi.fn<() => Promise<void>>(),
  })

  return <>{sessionsActions}{sessionsSearch}{sessionsBody}</>
}

describe('useWorkspaceSessionSection', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0)
      return 0
    })
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('says that there are no live sessions only after the first answer', () => {
    const { rerender } = render(<Harness sessions={[]} loaded={false} />)
    expect(screen.getByRole('status', { name: 'Loading' })).toBeTruthy()
    expect(screen.queryByText('No live sessions')).toBeNull()
    rerender(<Harness sessions={[]} />)
    expect(screen.getByText('No live sessions')).toBeTruthy()
  })

  it('follows the start of a session that is resumed from the history', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ name: 'old-one' }))))
    const followStart = vi.fn(async () => true)
    const past = { id: 'id-1', provider: 'claude', title: 'old-one', summary: 'the old work', timestamp: '2026-12-24T00:00:00.000Z' } as unknown as HistorySession
    render(<Harness sessions={[]} history={[past]} followStart={followStart} />)
    fireEvent.click(screen.getByTitle(/history/i))
    fireEvent.click(screen.getByText('old-one'))
    await waitFor(() => expect(followStart).toHaveBeenCalledWith('old-one'))
  })

  it('takes the keys in the session search when it opens', () => {
    render(<Harness sessions={[makeSession('codex-a', 'idle')]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Search sessions' }))
    expect(document.activeElement).toBe(screen.getByPlaceholderText('Search live sessions...'))
  })

  it('Escape empties the session search, but not while an input method is open', () => {
    render(<Harness sessions={[makeSession('codex-a', 'idle')]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Search sessions' }))
    const input = screen.getByPlaceholderText<HTMLInputElement>('Search live sessions...')
    fireEvent.change(input, { target: { value: 'zzz' } })
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true })
    expect(input.value).toBe('zzz')
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input.value).toBe('')
  })

  it('keeps an inline rename draft when a starting session becomes idle', () => {
    const initialSession = makeSession('codex-starting', 'starting')
    const { rerender } = render(<Harness sessions={[initialSession]} />)

    fireEvent.contextMenu(screen.getByText('codex-starting'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))

    const input = screen.getByDisplayValue('codex-starting')
    fireEvent.change(input, { target: { value: 'draft-name' } })

    rerender(<Harness sessions={[{ ...initialSession, status: 'idle' }]} />)

    expect(screen.getByDisplayValue('draft-name')).toBeTruthy()
  })

  it('collapses and expands a parent session to hide/show its children', () => {
    const sessions = [
      makeSession('parent', 'idle'),
      makeSession('child', 'idle', 'parent'),
    ]
    render(<Harness sessions={sessions} />)

    expect(screen.getByText('child')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Collapse parent' }))
    expect(screen.queryByText('child')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Expand parent' }))
    expect(screen.getByText('child')).toBeTruthy()
  })

  it('asks before it kills a tmux session that yaco did not start, and only then', () => {
    const killSession = vi.fn<(session: Pick<AgentSession, 'name' | 'provider'>) => Promise<void>>(async () => {})
    render(<Harness killSession={killSession} sessions={[
      makeSession('worker', 'idle'), { ...makeSession('mine', 'idle'), provider: 'shell', unmanaged: true },
    ]} />)
    expect(screen.getAllByText('not managed')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Kill session worker' }))
    expect(killSession.mock.calls).toEqual([[expect.objectContaining({ name: 'worker', provider: 'codex' })]])

    fireEvent.click(screen.getByRole('button', { name: 'Kill session mine' }))
    expect(killSession).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Kill' }))
    expect(killSession).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'mine', provider: 'shell' }))
  })

  it('moves no row below the pointer until the pointer leaves the list', () => {
    const names = () => screen.getAllByTitle(/^(a|b)$/).map(row => row.textContent)
    const { rerender } = render(<Harness sessions={[makeSession('a', 'idle'), makeSession('b', 'idle')]} />)
    const list = screen.getByText('a').closest('.session-row')!.parentElement!
    fireEvent.pointerEnter(list, { pointerType: 'mouse' })
    rerender(<Harness sessions={[makeSession('b', 'blocked'), makeSession('a', 'idle')]} waits={{ b: { kind: 'needs-you', since: 1 } }} />)
    expect(names()).toEqual(['a', 'b'])
    expect(screen.queryByText('Needs you', { selector: '.session-group' })).toBeNull()
    fireEvent.pointerLeave(list, { pointerType: 'mouse' })
    expect(names()).toEqual(['b', 'a'])
    expect(screen.getByLabelText('1 waiting')).toBeTruthy()
  })

  it('moves the rows below a pointer that rests, until it moves again', () => {
    vi.useFakeTimers()
    try {
      const names = () => screen.getAllByTitle(/^(a|b)$/).map(row => row.textContent)
      const [a, b] = [makeSession('a', 'idle'), makeSession('b', 'idle')]
      const { rerender } = render(<Harness sessions={[a, b]} />)
      const list = screen.getByText('a').closest('.session-row')!.parentElement!
      fireEvent.pointerEnter(list, { pointerType: 'mouse' })
      rerender(<Harness sessions={[a, { ...b, status: 'processing' }]} />)
      act(() => { vi.advanceTimersByTime(2900) })
      fireEvent.pointerMove(list, { pointerType: 'mouse' })
      act(() => { vi.advanceTimersByTime(2900) })
      expect(names()).toEqual(['a', 'b'])
      act(() => { vi.advanceTimersByTime(200) })
      expect(names()).toEqual(['b', 'a'])
      fireEvent.wheel(list)
      rerender(<Harness sessions={[a, b]} />)
      expect(names()).toEqual(['b', 'a'])
      // A finger is on the list too: only its end counts.
      fireEvent.touchStart(list)
      fireEvent.pointerMove(list, { pointerType: 'mouse' })
      act(() => { vi.advanceTimersByTime(4000) })
      expect(names()).toEqual(['b', 'a'])
    } finally { vi.useRealTimers() }
  })

  it('names the project of a child from elsewhere, below its parent, and does not count its wait', () => {
    const child = { ...makeSession('child', 'blocked', 'lead'), project: 'other' }
    render(<Harness sessions={[child, makeSession('lead', 'processing'), makeSession('asks', 'blocked')]}
      waits={{ child: { kind: 'needs-you', since: 1 }, asks: { kind: 'needs-you', since: 2 } }} />)
    const rows = [...document.querySelectorAll('.session-row')].map(el => el.textContent)
    expect(rows[0]).toContain('lead')
    expect(rows[1]).toContain('child')
    expect(screen.getAllByLabelText(/^project /).map(el => el.getAttribute('aria-label'))).toEqual(['project other'])
    expect(screen.getByLabelText('1 waiting')).toBeTruthy()
    // The new session would start at the home of the child, so not in this list.
    fireEvent.contextMenu(document.querySelectorAll('.session-row')[1])
    expect(screen.getByText('Rename')).toBeTruthy()
    expect(screen.queryByText(/^Continue in/)).toBeNull()
  })

  it('folds the quiet sessions, also after a reload', () => {
    const sessions = [makeSession('works', 'processing'), makeSession('rests', 'idle')]
    const { unmount } = render(<Harness sessions={sessions} />)
    fireEvent.click(screen.getByRole('button', { name: 'Quiet sessions' }))
    expect(screen.queryByText('rests')).toBeNull()
    expect(screen.getByText('works')).toBeTruthy()
    unmount()
    render(<Harness sessions={sessions} />)
    expect(screen.queryByText('rests')).toBeNull()
  })

  it('names the hidden child that asks, on its folded parent', () => {
    render(<Harness sessions={[makeSession('lead', 'idle'), { ...makeSession('worker', 'blocked', 'lead'), blockReason: 'permission' }]} waits={{ worker: { kind: 'needs-you', since: 1 } }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Collapse lead' }))
    expect(screen.getByText('worker: Needs approval')).toBeTruthy()
  })

  it('counts nothing as waiting while the parent has the request', () => {
    render(<Harness sessions={[makeSession('lead', 'idle'), { ...makeSession('worker', 'blocked', 'lead'), blockReason: 'permission' }]} waits={{ worker: { kind: 'with-parent', since: 0 } }} />)
    expect(screen.getByText('Asked its parent')).toBeTruthy()
    expect(screen.queryByLabelText(/waiting/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Collapse lead' }))
    expect(screen.queryByText(/^worker: /)).toBeNull()
  })

  it('holds the rows for a touch until its click has come', () => {
    vi.useFakeTimers()
    try {
      const names = () => screen.getAllByTitle(/^(a|b)$/).map(row => row.textContent)
      const [a, b] = [makeSession('a', 'idle'), makeSession('b', 'idle')]
      const { rerender } = render(<Harness sessions={[a, b]} />)
      const list = screen.getByText('a').closest('.session-row')!.parentElement!
      fireEvent.touchStart(list)
      rerender(<Harness sessions={[a, { ...b, status: 'processing' }]} />)
      fireEvent.pointerLeave(list, { pointerType: 'touch' })
      act(() => { vi.advanceTimersByTime(1000) })
      expect(names()).toEqual(['a', 'b'])
      // Two fingers on one node, and one on another: the last end counts. A finger outside the list does not.
      fireEvent.touchStart(list)
      const row = screen.getByText('b')
      fireEvent.touchStart(row, { touches: [{ clientX: 1, clientY: 1 }] })
      fireEvent.touchEnd(list, { targetTouches: [{}] })
      fireEvent.touchEnd(list, { targetTouches: [] })
      act(() => { vi.advanceTimersByTime(1000) })
      expect(names()).toEqual(['a', 'b'])
      fireEvent.touchEnd(row, { touches: [{}], targetTouches: [] })
      act(() => { vi.advanceTimersByTime(300) })
      expect(names()).toEqual(['a', 'b'])
      act(() => { vi.advanceTimersByTime(100) })
      expect(names()).toEqual(['b', 'a'])
    } finally { vi.useRealTimers() }
  })

  it('waits with a pin of another device, and shows a pin of its own at once', () => {
    const names = () => screen.getAllByTitle(/^(a|b)$/).map(row => row.textContent)
    const sessions = [makeSession('a', 'idle'), makeSession('b', 'idle')]
    const { rerender } = render(<Harness sessions={sessions} />)
    fireEvent.pointerEnter(screen.getByText('a').closest('.session-row')!.parentElement!, { pointerType: 'mouse' })
    rerender(<Harness sessions={sessions} pins={['b']} />)
    expect(names()).toEqual(['a', 'b'])
    fireEvent.click(screen.getByRole('button', { name: 'Unpin b' }))
    expect(names()).toEqual(['b', 'a'])
  })

  it('shows a new session also when Quiet is folded and the pointer is on the list', () => {
    const quiet = makeSession('rests', 'idle')
    const { rerender } = render(<Harness sessions={[quiet]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Quiet sessions' }))
    fireEvent.pointerEnter(screen.getByRole('button', { name: 'Quiet sessions' }).parentElement!, { pointerType: 'mouse' })
    rerender(<Harness sessions={[makeSession('new', 'processing'), quiet]} />)
    expect(screen.getByText('new')).toBeTruthy()
  })

  it('keeps a renamed parent folded', () => {
    const child = { ...makeSession('kid', 'idle', 'lead'), createdAt: 'k' }
    const { rerender } = render(<Harness sessions={[{ ...makeSession('lead', 'idle'), createdAt: 'l' }, child]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Collapse lead' }))
    rerender(<Harness sessions={[{ ...makeSession('lead2', 'idle'), createdAt: 'l' }, { ...child, parentSession: 'lead2' }]} />)
    expect(screen.getByText('lead2')).toBeTruthy()
    expect(screen.queryByText('kid')).toBeNull()
  })

  it('names the child that is in the bell before one that was dismissed', () => {
    const child = (name: string, at: string) => ({ ...makeSession(name, 'blocked', 'lead'), blockReason: 'question' as const, statusEnteredAt: at })
    render(<Harness sessions={[makeSession('lead', 'idle'), child('old', '2026-12-01T00:00:00Z'), child('live', '2026-12-20T00:00:00Z')]} waits={{ live: { kind: 'needs-you', since: Date.parse('2026-12-20T00:00:00Z') } }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Collapse lead' }))
    expect(screen.getByText('live: Has a question')).toBeTruthy()
  })

  it('says on a second line that an agent asks beside its work', () => {
    render(<Harness sessions={[makeSession('asks', 'processing'), makeSession('works', 'processing')]} waits={{ asks: { kind: 'needs-you', since: 1 } }} />)
    const lines = (name: string) => screen.getByTitle(name).closest('.session-row')!.getAttribute('data-lines')
    expect(screen.getAllByText('Has a question')).toHaveLength(1)
    expect([lines('asks'), lines('works')]).toEqual(['2', '1'])
  })

  it('names a hidden child that asks beside its work', () => {
    render(<Harness sessions={[makeSession('lead', 'processing'), makeSession('kid', 'processing', 'lead')]} waits={{ kid: { kind: 'needs-you', since: 1 } }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Collapse lead' }))
    expect(screen.getByText('kid: Has a question')).toBeTruthy()
    expect(screen.getByTitle('lead').closest('.session-row')!.getAttribute('data-lines')).toBe('2')
  })

  it('keeps the place of a new session that took the place of another new one', () => {
    const names = () => screen.getAllByTitle(/^(a|w\d)$/).map(row => row.textContent)
    const a = makeSession('a', 'idle')
    const { rerender } = render(<Harness sessions={[a]} />)
    fireEvent.pointerEnter(screen.getByText('a').closest('.session-row')!.parentElement!, { pointerType: 'mouse' })
    rerender(<Harness sessions={[a, makeSession('w0', 'processing')]} />)
    rerender(<Harness sessions={[a, makeSession('w1', 'processing')]} />)
    const lines = () => screen.getByTitle('w1').closest('.session-row')!.getAttribute('data-lines')
    const before = lines()
    const blocked = [makeSession('w1', 'blocked'), makeSession('w2', 'blocked')]
    rerender(<Harness sessions={[a, ...blocked]} waits={{ w1: { kind: 'needs-you', since: 2 }, w2: { kind: 'needs-you', since: 1 } }} />)
    expect(names()).toEqual(['a', 'w1', 'w2'])
    expect(lines()).toBe(before)
  })

  it('ends the hold of a touch also when the touched row is gone', () => {
    vi.useFakeTimers()
    try {
      const { rerender, container } = render(<Harness sessions={[makeSession('a', 'idle'), makeSession('b', 'idle')]} />)
      const touched = screen.getByText('a')
      fireEvent.touchStart(touched, { touches: [{ clientX: 1, clientY: 1 }] })
      rerender(<Harness sessions={[makeSession('b', 'idle')]} />)
      expect(container.querySelectorAll('.session-row')).toHaveLength(2)
      fireEvent.touchEnd(touched, { targetTouches: [] })
      act(() => { vi.advanceTimersByTime(400) })
      expect(container.querySelectorAll('.session-row')).toHaveLength(1)
    } finally { vi.useRealTimers() }
  })
})

it('shows the history that somebody asked for before the panel was there', () => {
  setSessionTab('history')
  render(<Harness sessions={[]} />)
  expect(screen.getByTitle('Show live sessions')).toBeTruthy()
})

it('reads the history each time that its tab opens', () => {
  vi.stubGlobal('requestAnimationFrame', () => 0)
  const refresh = vi.fn(async () => {})
  render(<Harness sessions={[]} refreshHistory={refresh} />)
  for (let i = 0; i < 3; i++) fireEvent.click(screen.getByTitle(/^Show (history|live sessions)$/))
  expect(refresh).toHaveBeenCalledTimes(2)
  cleanup()
  vi.unstubAllGlobals()
})
