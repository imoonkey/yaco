// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'

vi.stubGlobal('matchMedia', () => ({ matches: false }))
import { renderHook, cleanup, act } from '@testing-library/react'
import {
  useWorkspaceSessions,
  resolveSessionClick,
  resolveOpenBeside,
  findRenames,
  nameNow,
  loadSessionIds,
  saveSessionIds,
  STARTING_SESSION_PREFIX,
} from '../useWorkspaceSessions'
import { toast } from 'sonner'
import { ApiError } from '../../lib/apiError'
import { closeSession, continueSession, fetchSessions, renameSession, sessionStarted, startSession } from '../../hooks/useApi'
import type { AgentSession } from '../../types'

vi.mock('../../hooks/useApi', () => ({
  startSession: vi.fn(),
  fetchSessions: vi.fn(),
  continueSession: vi.fn(),
  sessionStarted: vi.fn(async () => true),
  closeSession: vi.fn(),
  renameSession: vi.fn(),
}))

vi.mock('../../hooks/usePinnedSessions', () => ({
  usePinnedSessions: () => ({ pinnedSessions: [], setPinnedSessions: vi.fn() }),
}))

function makeSession(name: string, status: AgentSession['status'] = 'idle', parentSession?: string): AgentSession {
  return { name, provider: 'claude', status, project: 'test', summary: '', parentSession }
}

function makeOpts(overrides: Partial<Parameters<typeof useWorkspaceSessions>[0]> = {}) {
  return {
    projectPath: '/test',
    sessions: [] as AgentSession[],
    current: true,
    refreshSessions: vi.fn(),
    ackSession: vi.fn<(project: string, sessionName: string) => void>(),
    projectName: 'test',
    onAttachSession: vi.fn(),
    ...overrides,
  }
}

// --- resolveSessionClick (flat focus | create — no rebind) ------------------

describe('resolveSessionClick', () => {
  it('focuses the terminal tab already showing the session (no rebind, no dup PTY)', () => {
    const bindings = { 'terminal': 's1', 'terminal:2': 's2' }
    expect(resolveSessionClick('s2', bindings)).toEqual({ kind: 'focus', terminalId: 'terminal:2' })
  })

  it('creates — never rebinds — when the session is not shown, even with live terminals', () => {
    expect(resolveSessionClick('s3', { terminal: 's1' })).toEqual({ kind: 'create' })
  })

  it('creates when no terminal exists', () => {
    expect(resolveSessionClick('s3', {})).toEqual({ kind: 'create' })
  })

  it('prefers focus over create when the session is already shown', () => {
    const bindings = { 'terminal': 's1', 'terminal:2': 's2' }
    expect(resolveSessionClick('s1', bindings)).toEqual({ kind: 'focus', terminalId: 'terminal' })
  })
})

// --- resolveOpenBeside (1-per-session guard) --------------------------------

describe('resolveOpenBeside', () => {
  it('focuses the existing terminal for an already-shown session', () => {
    expect(resolveOpenBeside('s1', { 'terminal:2': 's1' })).toEqual({ kind: 'focus', terminalId: 'terminal:2' })
  })

  it('signals create for a not-yet-shown session', () => {
    expect(resolveOpenBeside('s9', { terminal: 's1' })).toEqual({ kind: 'create' })
  })
})

describe('nameNow', () => {
  const at = (name: string, createdAt?: string) => ({ ...makeSession(name), createdAt })

  it('finds the session of an old row: with its new name, and not another one with its name', () => {
    expect(nameNow(at('a', '1'), [at('b', '1'), at('a', '2')])).toBe('b')
    expect(nameNow(at('a', '1'), [at('a', '2')])).toBeUndefined()
    expect(nameNow(at('a', '1'), [at('b', '1'), at('a', '1')])).toBe('a')
  })

  it('is the name of a row that this page just started', () => {
    expect(nameNow(at('a'), [])).toBe('a')
  })
})

describe('the stored session ids', () => {
  afterEach(() => { localStorage.clear() })

  it('a name that a session of another project has now is no old name of this project', () => {
    saveSessionIds('p', new Map([['x', '1'], ['z', '3']]))
    expect(findRenames(loadSessionIds('p'), new Map([['y', '1'], ['z', '3']]))).toEqual(new Map([['x', 'y']]))
    saveSessionIds('q', new Map([['x', '9']]))
    expect(loadSessionIds('p')).toEqual(new Map([['z', '3']]))
    expect(findRenames(loadSessionIds('p'), new Map([['y', '1'], ['z', '3']]))).toEqual(new Map())
  })

  it('each of two projects with the same session finds its rename', () => {
    saveSessionIds('home', new Map([['child', '1']]))
    saveSessionIds('parent', new Map([['lead', '2'], ['child', '1']]))
    saveSessionIds('parent', new Map([['lead', '2'], ['renamed', '1']]))
    expect(findRenames(loadSessionIds('home'), new Map([['renamed', '1']]))).toEqual(new Map([['child', 'renamed']]))
  })
})

// --- rename (rebinds bound terminals via the provider callback) -------------

describe('useWorkspaceSessions rename', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks() })

  it('renames the session and rebinds every bound terminal', async () => {
    vi.mocked(renameSession).mockResolvedValue(undefined)
    const onRenamed = vi.fn()
    const opts = makeOpts({ sessions: [makeSession('s1', 'processing')], onRenamed })
    const { result } = renderHook((props) => useWorkspaceSessions(props), { initialProps: opts })

    await act(async () => { await result.current.handleRenameSession(makeSession('s1'), 's2') })

    expect(renameSession).toHaveBeenCalledWith('s1', 's2')
    expect(onRenamed).toHaveBeenCalledWith('s1', 's2')
  })

  it('has the new name until the list has it, and none after a failure', async () => {
    vi.spyOn(toast, 'error').mockReturnValue('id')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let end!: () => void
    let fail!: (err: Error) => void
    let listed!: () => void
    vi.mocked(renameSession).mockReturnValueOnce(new Promise(resolve => { end = resolve }))
    const refreshSessions = () => new Promise<void>(resolve => { listed = resolve })
    const opts = makeOpts({ sessions: [makeSession('s1')], refreshSessions })
    const { result } = renderHook(() => useWorkspaceSessions(opts))

    act(() => { void result.current.handleRenameSession(makeSession('s1'), 's2') })
    expect(result.current.renaming.get('s1')).toBe('s2')
    await act(async () => { end() })
    expect(result.current.renaming.get('s1')).toBe('s2')
    await act(async () => { listed() })
    expect(result.current.renaming.size).toBe(0)

    vi.mocked(renameSession).mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
    act(() => { void result.current.handleRenameSession(makeSession('s1'), 's3') })
    expect(result.current.renaming.get('s1')).toBe('s3')
    await act(async () => { fail(new Error('name is in use')) })
    expect(result.current.renaming.size).toBe(0)
  })
})

describe('useWorkspaceSessions orderedSessions', () => {
  afterEach(() => {
    cleanup()
  })

  it('includes an unpinned crashed session and surfaces it ahead of idle', () => {
    const crashed: AgentSession = {
      name: 'boom', provider: 'codex', status: 'crashed', exitCode: 1, project: 'test', summary: '',
    }
    const opts = makeOpts({ sessions: [makeSession('calm', 'idle'), crashed] })
    const { result } = renderHook((props) => useWorkspaceSessions(props), { initialProps: opts })
    const names = result.current.orderedSessions.map((s) => s.name)
    expect(names).toContain('boom') // regression: crashed must not be dropped from the list
    expect(names.indexOf('boom')).toBeLessThan(names.indexOf('calm')) // crashed leads idle
  })
})

describe('useWorkspaceSessions with a child of another project', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks() })

  it('finds its badge and its wait, and marks it as read, in its own project', async () => {
    const wait = { kind: 'ready', since: 1 } as const
    const badge = { count: 1, color: 'yellow' } as const
    const child = { ...makeSession('child', 'idle', 'lead'), project: 'other' }
    const ackSession = vi.fn<(project: string, sessionName: string) => void>()
    const opts = makeOpts({
      ackSession,
      sessions: [makeSession('lead'), child],
      badgesBySession: { 'other::child': badge },
      sessionWaits: new Map([['other::child', wait]]),
    })
    const { result } = renderHook(() => useWorkspaceSessions(opts))
    expect(result.current.getSessionBadge('child')).toEqual(badge)
    expect(result.current.getSessionWait('child')).toEqual(wait)
    await act(() => result.current.markSubtreeRead(makeSession('lead')))
    expect(ackSession.mock.calls).toEqual([['test', 'lead'], ['other', 'child']])
  })
})

describe('useWorkspaceSessions optimistic start', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks() })

  it('shows a starting placeholder immediately and reconciles it when the real session lands', async () => {
    // POST resolves with the real handle, but the list won't include it until a
    // later poll — the placeholder must bridge that gap, then disappear.
    let resolveStart: (name: string) => void = () => {}
    vi.mocked(startSession).mockReturnValue(new Promise<string>((res) => { resolveStart = res }))

    const opts = makeOpts({ sessions: [] as AgentSession[] })
    const { result, rerender } = renderHook((props) => useWorkspaceSessions(props), { initialProps: opts })

    // Click new-session: a starting placeholder appears synchronously.
    act(() => { void result.current.handleNewSession('codex') })
    const placeholder = result.current.orderedSessions.find(s => s.name.startsWith(STARTING_SESSION_PREFIX))
    expect(placeholder).toBeTruthy()
    expect(placeholder!.status).toBe('starting')
    expect(placeholder!.provider).toBe('codex')

    // POST resolves with the real handle; the optimistic row adopts it (still
    // 'starting') and bridges until the server list catches up.
    await act(async () => { resolveStart('codex-real') })
    const bridged = result.current.orderedSessions.find(s => s.name === 'codex-real')
    expect(bridged?.status).toBe('starting')

    // Server poll now includes the real session → placeholder reconciles away.
    rerender(makeOpts({ sessions: [makeSession('codex-real', 'processing')] }))
    const names = result.current.orderedSessions.map(s => s.name)
    expect(names).toContain('codex-real')
    expect(names.some(n => n.startsWith(STARTING_SESSION_PREFIX))).toBe(false)
  })

  it('drops the placeholder if the start fails', async () => {
    vi.mocked(startSession).mockRejectedValue(new Error('boom'))
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const { result } = renderHook((props) => useWorkspaceSessions(props), { initialProps: makeOpts() })
    await act(async () => { await result.current.handleNewSession('codex') })

    expect(result.current.orderedSessions.some(s => s.name.startsWith(STARTING_SESSION_PREFIX))).toBe(false)
  })

  it('continues a session in a new one, which opens as a new session does', async () => {
    vi.mocked(startSession).mockClear()
    vi.mocked(continueSession).mockResolvedValue('codex-next')
    const onAttachSession = vi.fn()
    const { result } = renderHook((props) => useWorkspaceSessions(props), { initialProps: makeOpts({ onAttachSession }) })
    await act(async () => { await result.current.handleContinueSession(makeSession('claude-old'), 'codex') })

    expect(continueSession).toHaveBeenCalledWith('claude-old', 'codex')
    expect(startSession).not.toHaveBeenCalled()
    expect(onAttachSession).toHaveBeenCalledWith('codex-next')
  })

  it('shows the terminal while the provider starts, and says why the start failed', async () => {
    let fail: (e: Error) => void = () => {}
    vi.mocked(startSession).mockResolvedValue('claude-new')
    vi.mocked(sessionStarted).mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const error = vi.spyOn(toast, 'error')
    const onAttachSession = vi.fn()
    const { result } = renderHook((props) => useWorkspaceSessions(props), { initialProps: makeOpts({ onAttachSession }) })
    await act(async () => { void result.current.handleNewSession('claude') })
    expect(onAttachSession).toHaveBeenCalledWith('claude-new')
    expect([...result.current.launching]).toEqual([['claude-new', 'held']])

    await act(async () => { fail(new ApiError(500, { error: 'claude exited 1' })) })
    expect([...result.current.launching]).toEqual([['claude-new', 'returned']])
    expect(error.mock.calls.map(([message]) => message)).toEqual(['Failed to start the session: claude exited 1'])
    expect(result.current.orderedSessions).toEqual([])
  })

  it('does not hold the input of a shell, which takes it at once', async () => {
    vi.mocked(startSession).mockResolvedValue('shell-new')
    vi.mocked(sessionStarted).mockClear()
    const onAttachSession = vi.fn()
    const { result } = renderHook((props) => useWorkspaceSessions(props), { initialProps: makeOpts({ onAttachSession }) })
    await act(async () => { await result.current.handleNewSession('shell') })
    expect(onAttachSession).toHaveBeenCalledWith('shell-new')
    expect(sessionStarted).not.toHaveBeenCalled()
    expect(result.current.launching.size).toBe(0)
  })

  it('holds the input of a session under its new name', async () => {
    let end: (takesInput: boolean) => void = () => {}
    vi.mocked(sessionStarted).mockReturnValueOnce(new Promise(resolve => { end = resolve }))
    const old = { ...makeSession('claude-new', 'starting'), createdAt: 'at-1' }
    const { result, rerender } = renderHook((props) => useWorkspaceSessions(props), { initialProps: makeOpts({ sessions: [old] }) })
    await act(async () => { void result.current.followStart('claude-new') })
    rerender(makeOpts({ sessions: [{ ...old, name: 'mine' }] }))
    expect(result.current.launching.get('mine')).toBe('held')
    await act(async () => { await result.current.handleRenameSession({ ...old, name: 'mine' }, 'other') })
    expect([...result.current.launching.keys()], 'the list has the old name still').toEqual(['other', 'mine'])
    await act(async () => { end(true) })
    expect(result.current.launching.size).toBe(0)
  })

  it.each([['soon', 100], ['after the hold of the keys', 9_000]])('a session that the user renames and ends %s is no failed start', async (_when, ms) => {
    vi.useFakeTimers()
    let fail: (e: Error) => void = () => {}
    vi.mocked(sessionStarted).mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
    const error = vi.spyOn(toast, 'error')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { result } = renderHook((props) => useWorkspaceSessions(props), { initialProps: makeOpts({ sessions: [makeSession('claude-new', 'starting')] }) })
    let started: Promise<boolean>
    await act(async () => { started = result.current.followStart('claude-new') })
    await act(async () => { await result.current.handleRenameSession(makeSession('claude-new'), 'mine') })
    act(() => { vi.advanceTimersByTime(ms) })
    await act(async () => { await result.current.killSession(makeSession('mine')) })
    await act(async () => { fail(new ApiError(500, { error: 'Session "claude-new" ended during its start' })) })
    expect(await started!).toBe(false)
    expect(error).not.toHaveBeenCalled()
    vi.useRealTimers()
  })

  it.each([new TypeError('Failed to fetch'), new ApiError(502, {})])('a lost connection is not a failed start: %s', async (lost) => {
    vi.mocked(sessionStarted).mockRejectedValueOnce(lost)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const error = vi.spyOn(toast, 'error')
    const { result } = renderHook((props) => useWorkspaceSessions(props), { initialProps: makeOpts() })
    await act(async () => { expect(await result.current.followStart('claude-new')).toBe(true) })
    expect(result.current.launching.get('claude-new')).toBe('returned')
    expect(error).not.toHaveBeenCalled()
  })

  it('holds the input for eight seconds at most: a dialog can wait for the user', async () => {
    vi.useFakeTimers()
    try {
      vi.mocked(sessionStarted).mockReturnValueOnce(new Promise(() => {}))
      const { result } = renderHook((props) => useWorkspaceSessions(props), { initialProps: makeOpts() })
      act(() => { void result.current.followStart('claude-new') })
      act(() => { vi.advanceTimersByTime(7_999) })
      expect(result.current.launching.get('claude-new')).toBe('held')
      act(() => { vi.advanceTimersByTime(1) })
      expect(result.current.launching.get('claude-new')).toBe('returned')
    } finally {
      vi.useRealTimers()
    }
  })

  it('returns the input when a dialog waits for the user, and then forgets the start', async () => {
    vi.useFakeTimers()
    try {
      vi.mocked(sessionStarted).mockResolvedValueOnce(false)
      const { result } = renderHook((props) => useWorkspaceSessions(props), { initialProps: makeOpts() })
      await act(async () => { expect(await result.current.followStart('claude-new')).toBe(true) })
      expect(result.current.launching.get('claude-new')).toBe('returned')
      act(() => { vi.advanceTimersByTime(1_000) })
      expect(result.current.launching.size).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('says why a session cannot be continued', async () => {
    vi.mocked(continueSession).mockRejectedValue(new Error('the session has no transcript yet'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const error = vi.spyOn(toast, 'error')
    const { result } = renderHook((props) => useWorkspaceSessions(props), { initialProps: makeOpts() })
    await act(async () => { await result.current.handleContinueSession(makeSession('claude-old'), 'codex') })

    expect(error.mock.calls.map(([message]) => message)).toEqual(['Failed to start the session: the session has no transcript yet'])
    expect(result.current.orderedSessions.some(s => s.name.startsWith(STARTING_SESSION_PREFIX))).toBe(false)
  })

  it('retires a nameless placeholder when its real session appears before the POST resolves (no duplicate row)', async () => {
    // The sessions-dir watcher can surface the real session in the list before the
    // start POST returns its handle — so the placeholder (still name-null) can't be
    // matched by name and must be retired by provider correlation, not left to
    // double the real row.
    vi.mocked(startSession).mockReturnValue(new Promise<string>(() => {})) // never resolves

    const { result, rerender } = renderHook(
      (props) => useWorkspaceSessions(props),
      { initialProps: makeOpts({ sessions: [] as AgentSession[] }) },
    )

    act(() => { void result.current.handleNewSession('codex') })
    expect(result.current.orderedSessions.some(s => s.name.startsWith(STARTING_SESSION_PREFIX))).toBe(true)

    // Server list gains the real codex session while the POST is still in flight.
    const codexReal: AgentSession = { name: 'codex-real', provider: 'codex', status: 'processing', project: 'test', summary: '' }
    await act(async () => { rerender(makeOpts({ sessions: [codexReal] })) })

    const names = result.current.orderedSessions.map(s => s.name)
    expect(names).toEqual(['codex-real'])
  })

  it('does not consume a placeholder against sessions already present at first load', async () => {
    // The first real (non-null) server snapshot is a baseline, not a set of
    // "appearances" — a pre-existing same-provider session must not retire the
    // placeholder; only a genuinely new session (a later snapshot) does.
    vi.mocked(startSession).mockReturnValue(new Promise<string>(() => {})) // never resolves
    const existing: AgentSession = { name: 'codex-existing', provider: 'codex', status: 'idle', project: 'test', summary: '' }

    const { result, rerender } = renderHook(
      (props) => useWorkspaceSessions(props),
      { initialProps: makeOpts({ sessions: null }) }, // no snapshot yet
    )

    act(() => { void result.current.handleNewSession('codex') })
    // First real snapshot already holds an unrelated codex session — placeholder survives.
    await act(async () => { rerender(makeOpts({ sessions: [existing] })) })
    expect(result.current.orderedSessions.some(s => s.name.startsWith(STARTING_SESSION_PREFIX))).toBe(true)

    // A genuinely new codex session then appears → placeholder is retired, no dup.
    const mine: AgentSession = { name: 'codex-mine', provider: 'codex', status: 'processing', project: 'test', summary: '' }
    await act(async () => { rerender(makeOpts({ sessions: [existing, mine] })) })
    const names = result.current.orderedSessions.map(s => s.name).sort()
    expect(names).toEqual(['codex-existing', 'codex-mine'])
  })
})

describe('useWorkspaceSessions markSubtreeRead', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('acks the parent and every descendant, skipping an unrelated sibling', async () => {
    const sessions = [
      makeSession('parent'),
      makeSession('childA', 'idle', 'parent'),
      makeSession('childB', 'idle', 'parent'),
      makeSession('grandchild', 'idle', 'childB'),
      makeSession('sibling'),
    ]
    const ackSession = vi.fn<(project: string, sessionName: string) => void>()
    const opts = makeOpts({ sessions, ackSession })
    const { result } = renderHook((props) => useWorkspaceSessions(props), { initialProps: opts })

    await act(() => result.current.markSubtreeRead(makeSession('parent')))

    const acked = ackSession.mock.calls.map(([, name]) => name)
    expect(new Set(acked)).toEqual(new Set(['parent', 'childA', 'childB', 'grandchild']))
    expect(acked).not.toContain('sibling')
    for (const [project] of ackSession.mock.calls) expect(project).toBe('test')
  })
})

describe('useWorkspaceSessions — a failed kill or rename', () => {
  it('tells the user', async () => {
    const error = vi.spyOn(toast, 'error').mockReturnValue('id')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(closeSession).mockRejectedValueOnce(new Error('kill failed'))
    vi.mocked(renameSession).mockRejectedValueOnce(new Error('name is in use'))
    const { result } = renderHook(() => useWorkspaceSessions(makeOpts({ sessions: [makeSession('s1')] })))
    await act(() => result.current.killSession(makeSession('s1')))
    await act(() => result.current.handleRenameSession(makeSession('s1'), 's2'))
    expect(error.mock.calls.map(([message]) => message)).toEqual(['Failed to close s1: kill failed', 'Failed to rename s1: name is in use'])
  })
})

describe('useWorkspaceSessions — an act on a row of an old list', () => {
  beforeEach(() => { vi.clearAllMocks() })
  afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks() })
  const old: AgentSession = { ...makeSession('a'), createdAt: '1' }
  const acts = {
    kill: (m: ReturnType<typeof useWorkspaceSessions>) => m.killSession(old),
    rename: (m: ReturnType<typeof useWorkspaceSessions>) => m.handleRenameSession(old, 'x'),
    continue: (m: ReturnType<typeof useWorkspaceSessions>) => m.handleContinueSession(old, 'codex'),
  }
  const sent = { kill: closeSession, rename: renameSession, continue: continueSession }

  describe.each(['kill', 'rename', 'continue'] as const)('%s', (kind) => {
    it.each([true, false])('goes to the session of the row, or tells the user that it ended (list is current: %s)', async (current) => {
      const error = vi.spyOn(toast, 'error').mockReturnValue('id')
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const run = async (now: AgentSession[]) => {
        vi.mocked(fetchSessions).mockResolvedValue(now)
        const { result, unmount } = renderHook(() => useWorkspaceSessions(makeOpts({ sessions: current ? now : [old], current })))
        await act(async () => { await acts[kind](result.current) })
        unmount()
      }
      await run([{ ...makeSession('a'), createdAt: '9' }])
      expect(sent[kind]).not.toHaveBeenCalled()
      expect(String(error.mock.calls[0][0])).toContain('This session has ended')

      vi.mocked(sent.continue).mockResolvedValue('new')
      await run([{ ...makeSession('b'), createdAt: '1' }, { ...makeSession('a'), createdAt: '9' }])
      expect(vi.mocked(sent[kind]).mock.calls.map(([name]) => name)).toEqual(['b'])
    })
  })

  it('marks as read what belongs to the row now', async () => {
    vi.mocked(fetchSessions).mockResolvedValue([{ ...makeSession('b'), createdAt: '1' }, makeSession('child', 'idle', 'b'), { ...makeSession('a'), createdAt: '9' }])
    const ackSession = vi.fn<(project: string, sessionName: string) => void>()
    const opts = makeOpts({ sessions: [old], current: false, ackSession })
    const { result } = renderHook(() => useWorkspaceSessions(opts))
    await act(() => result.current.markSubtreeRead(old))
    expect(ackSession.mock.calls.map(([, name]) => name)).toEqual(['b', 'child'])
  })
})
