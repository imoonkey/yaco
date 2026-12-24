// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWorkspaceSessionSection } from '../useWorkspaceSessionSection'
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
    pinnedSet: new Set<string>(),
    getSessionBadge: () => null,
    isSessionReady: () => false,
    killSession: vi.fn<() => Promise<void>>(),
    handleNewSession: vi.fn<() => Promise<void>>(),
    handleContinueSession: vi.fn<() => Promise<void>>(),
    handleRenameSession: vi.fn<() => Promise<void>>(),
    togglePin: vi.fn<(name: string) => void>(),
    handlePinnedReorder: vi.fn<(from: string, to: string) => void>(),
    markSubtreeRead: vi.fn<(parentName: string) => void>(),
    detachActiveSession: vi.fn<() => boolean>(),
  }
}

function Harness({ sessions, loaded, killSession = vi.fn<() => Promise<void>>() }: { sessions: AgentSession[]; loaded?: boolean; killSession?: (session: Pick<AgentSession, 'name' | 'provider'>) => Promise<void> }) {
  const { sessionsActions, sessionsSearch, sessionsBody } = useWorkspaceSessionSection({
    sessionsMgr: { ...makeSessionsMgr(sessions, loaded), killSession },
    shownSessions: new Set<string>(),
    focusedSession: '',
    isMobile: false,
    isTouch: false,
    history: { data: [] as HistorySession[], loading: false, refresh: vi.fn<() => Promise<void>>() },
    projectPath: '/test',
    projectName: 'test',
    clickSession: vi.fn<(name: string) => void>(),
    openBeside: vi.fn<(name: string) => void>(),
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

  it('takes the keys in the session search when it opens', () => {
    render(<Harness sessions={[makeSession('codex-a', 'idle')]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Search sessions' }))
    expect(document.activeElement).toBe(screen.getByPlaceholderText('Search live sessions...'))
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
})
