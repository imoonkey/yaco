// @vitest-environment jsdom
//
// Characterization for the T1a data-resource adapters: the single-poller
// composition `useWorkspaceData` owns exactly one git poller, one sessions
// poller, and one sessions manager, and surfaces the explicit resource shape
// (no hook return type leaks into the public interfaces).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, cleanup, waitFor, act } from '@testing-library/react'
import { toast } from 'sonner'
import { useWorkspaceSessions } from '../useWorkspaceSessions'
import { useWorkspaceData } from '../resources'
import type { WorkspaceGitResource, WorkspaceSessionsResource } from '../resources'
import type { AgentSession, GitChange, SessionProvider } from '../../types'
import type { SessionWait } from '../sessionGroups'
import type { AttentionBadge } from '../../hooks/useAttention'

// Call-through spy on the sessions manager so we can count how many manager
// instances the composition mounts, without losing real behavior (the pinned
// load, ordering, shape mapping all still run).
vi.mock('../useWorkspaceSessions', async (importActual) => {
  const actual = await importActual<typeof import('../useWorkspaceSessions')>()
  return { ...actual, useWorkspaceSessions: vi.fn(actual.useWorkspaceSessions) }
})
const sessionsManagerSpy = vi.mocked(useWorkspaceSessions)

// --- H2: compile-time guard. tsc fails here if either public interface stops
// being an explicit field map (e.g. a `ReturnType<typeof ...>` leak reshapes
// the surface). Runtime shape checks below cannot see a type-only regression. ---
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T

// Exported so noUnusedLocals does not strip them; the `Expect<Equal<...>>`
// constraint is still evaluated at each alias declaration.
export type _GitResourceIsExplicit = Expect<Equal<WorkspaceGitResource, {
  changes: GitChange[]
  stale: boolean
  noRepo?: boolean
  stats?: { added: number; deleted: number }
  loading: boolean
  error: Error | null
  refresh: () => Promise<void>
}>>

export type _SessionsResourceIsExplicit = Expect<Equal<WorkspaceSessionsResource, {
  projectSessions: AgentSession[]
  launching: ReadonlySet<string>
  renaming: ReadonlyMap<string, string>
  whenCurrent: (name: string, act: (name: string) => void | Promise<void>) => void | Promise<void>
  followStart: (name: string) => Promise<boolean>
  orderedSessions: AgentSession[]
  pinnedSet: Set<string>
  liveSessionHandles: Set<string>
  getSessionBadge: (name: string) => AttentionBadge | null
  getSessionWait: (name: string) => SessionWait | undefined
  startSession: (provider: SessionProvider) => Promise<void>
  continueSession: (name: string, provider: SessionProvider) => Promise<void>
  killSession: (session: Pick<AgentSession, 'name' | 'provider'>) => Promise<void>
  renameSession: (oldName: string, newName: string) => Promise<void>
  togglePin: (name: string) => void
  reorderPinned: (fromName: string, toName: string) => void
  markSubtreeRead: (parentName: string) => void
  refresh: () => Promise<void>
}>>

// jsdom has no server for a WebSocket; the useSSE singleton constructs one when
// usePinnedSessions registers its 'ui-state:changed' listener.
class FakeWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  readonly url: string
  readyState = FakeWebSocket.CONNECTING
  constructor(url: string) { this.url = url }
  addEventListener(): void {}
  removeEventListener(): void {}
  close(): void { this.readyState = FakeWebSocket.CLOSED }
}

let fetchSpy: ReturnType<typeof vi.fn>

function installFetch() {
  fetchSpy = vi.fn(async (input: unknown) => {
    const url = String(input)
    const json = url.includes('/sessions/start')
      ? { name: 'started-handle' } // POST /sessions/start → { name }
      : url.includes('/git/') && url.includes('/status')
        ? { changes: [], stale: false }
        : [] // sessions + pinned-sessions both return arrays
    return { ok: true, status: 200, json: async () => json } as unknown as Response
  })
  vi.stubGlobal('fetch', fetchSpy)
}

const requestUrls = () => fetchSpy.mock.calls.map((c) => String(c[0]))
const countMatching = (re: RegExp) => requestUrls().filter((u) => re.test(u)).length
/** JSON bodies of the POST requests whose URL matches `re`. */
const postBodies = (re: RegExp) => fetchSpy.mock.calls
  .filter((c) => re.test(String(c[0])))
  .map((c) => JSON.parse(String((c[1] as RequestInit | undefined)?.body ?? '{}')))

const SESSIONS_ROUTE = /\/api\/sessions\?project=/
const SESSIONS_START_ROUTE = /\/api\/sessions\/start$/
const GIT_STATUS_ROUTE = /\/api\/git\/[^/]+\/status/
const PINNED_ROUTE = /\/api\/ui-state\/pinned-sessions\?project=/

function makeOpts() {
  return {
    projectName: 'res-proj',
    projectPath: '/tmp/res-proj',
    worktree: null,
    onAttachSession: vi.fn(),
    ackSession: vi.fn(),
  }
}

describe('useWorkspaceData single-poller composition', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    installFetch()
  })
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    vi.unstubAllGlobals()
  })

  it('mounts exactly one git poller and one sessions poller', async () => {
    renderHook(() => useWorkspaceData(makeOpts()))
    await waitFor(() => expect(fetchSpy.mock.calls.length).toBeGreaterThanOrEqual(2))
    expect(countMatching(GIT_STATUS_ROUTE)).toBe(1)
    expect(countMatching(SESSIONS_ROUTE)).toBe(1)
  })

  it('mounts exactly one sessions manager (never double-mounts) per render', async () => {
    let renders = 0
    renderHook(() => { renders++; return useWorkspaceData(makeOpts()) })
    await waitFor(() => expect(fetchSpy.mock.calls.length).toBeGreaterThanOrEqual(2))

    // The composition invokes the manager exactly once per render of itself.
    // A broken adapter that called useWorkspaceSessions twice (while still
    // polling useSessions once) would make this 2x the render count.
    expect(renders).toBeGreaterThanOrEqual(1)
    expect(sessionsManagerSpy).toHaveBeenCalledTimes(renders)

    // Independent side-effect proof: the manager's usePinnedSessions issues
    // exactly one pinned-sessions load on mount; a second manager instance
    // would double it.
    expect(countMatching(PINNED_ROUTE)).toBe(1)
  })

  it('exposes the explicit git + sessions resource shape', () => {
    const { result } = renderHook(() => useWorkspaceData(makeOpts()))

    const { git, sessions } = result.current
    expect(Array.isArray(git.changes)).toBe(true)
    expect(typeof git.stale).toBe('boolean')
    expect(typeof git.loading).toBe('boolean')
    expect(typeof git.refresh).toBe('function')

    expect(Array.isArray(sessions.projectSessions)).toBe(true)
    expect(Array.isArray(sessions.orderedSessions)).toBe(true)
    expect(sessions.pinnedSet).toBeInstanceOf(Set)
    expect(sessions.liveSessionHandles).toBeInstanceOf(Set)
    expect(typeof sessions.startSession).toBe('function')
    expect(typeof sessions.killSession).toBe('function')
    expect(typeof sessions.renameSession).toBe('function')
    expect(typeof sessions.togglePin).toBe('function')
    expect(typeof sessions.reorderPinned).toBe('function')
    expect(typeof sessions.refresh).toBe('function')
  })
})

// --- Worktree decouple (design §P3 sever-3) ---------------------------------
//
// The sessions resource is keyed by the BASE project — list reads by projectName,
// a new session spawns in projectPath — independent of the selected worktree. The
// worktree reaches ONLY the git resource. Proven at the data layer (fetch URLs +
// POST body), so a regression that re-couples session cwd to the worktree fails
// here, not just in the SessionsPanel render.
describe('useWorkspaceData — sessions decoupled from the worktree', () => {
  const WT = '/tmp/res-proj/.yaco/worktrees/wt'

  beforeEach(() => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    installFetch()
  })
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    vi.unstubAllGlobals()
  })

  it('reads the session list by projectName while git follows the worktree path', async () => {
    renderHook(() => useWorkspaceData({ ...makeOpts(), worktree: WT }))
    await waitFor(() => expect(fetchSpy.mock.calls.length).toBeGreaterThanOrEqual(2))

    const sessionUrls = requestUrls().filter((u) => SESSIONS_ROUTE.test(u))
    expect(sessionUrls).toHaveLength(1)
    expect(sessionUrls[0]).not.toContain('worktree=') // list ignores the worktree

    const gitUrls = requestUrls().filter((u) => GIT_STATUS_ROUTE.test(u))
    expect(gitUrls[0]).toContain(`worktree=${encodeURIComponent(WT)}`) // git follows it
  })

  it('starts a new session in the BASE projectPath, not the selected worktree', async () => {
    const { result } = renderHook(() =>
      useWorkspaceData({ ...makeOpts(), projectPath: '/tmp/res-proj', worktree: WT }),
    )
    await waitFor(() => expect(fetchSpy.mock.calls.length).toBeGreaterThanOrEqual(2))

    await act(async () => { await result.current.sessions.startSession('codex') })

    const starts = postBodies(SESSIONS_START_ROUTE)
    expect(starts).toHaveLength(1)
    expect(starts[0].cwd).toBe('/tmp/res-proj') // base root, never the worktree
  })
})

describe('useWorkspaceData — a click on a kept row', () => {
  const at = (name: string, createdAt: string) => ({ name, createdAt, provider: 'claude', status: 'idle', project: 'kept', summary: '' })
  let answers: Array<(sessions: unknown[]) => void>

  beforeEach(() => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    answers = []
    vi.stubGlobal('fetch', vi.fn((url: string) => (SESSIONS_ROUTE.test(url)
      ? new Promise(resolve => { answers.push(sessions => resolve({ ok: true, json: async () => sessions })) })
      : Promise.resolve({ ok: true, json: async () => [] }))))
  })
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

  /** The project was open, and it opens again: the rows of `before` are on screen. */
  const openAgain = async (before: unknown[]) => {
    const mount = () => renderHook(() => useWorkspaceData({ ...makeOpts(), projectName: 'kept' }))
    const first = mount()
    await act(async () => { answers.pop()!(before) })
    first.unmount()
    return mount()
  }

  it('waits for the list of now, and goes to the session of the row with its new name', async () => {
    const { result } = await openAgain([at('a', '1'), at('b', '2')])
    expect(result.current.sessions.projectSessions.map(s => s.name)).toEqual(['a', 'b'])
    expect(result.current.sessionsLoaded).toBe(false)
    const act1 = vi.fn()
    void result.current.sessions.whenCurrent('a', act1)
    expect(act1).not.toHaveBeenCalled()
    await act(async () => { answers.pop()!([at('a-new', '1'), at('a', '3')]) })
    expect(act1.mock.calls).toEqual([['a-new']])
    void result.current.sessions.whenCurrent('a', act1)
    expect(act1).toHaveBeenLastCalledWith('a')
  })

  it('does not open or kill a new session that has the name of an ended one', async () => {
    const said = vi.spyOn(toast, 'info').mockReturnValue('id')
    const { result } = await openAgain([at('a', '1')])
    const open = vi.fn()
    void result.current.sessions.whenCurrent('a', open)
    await act(async () => { await result.current.sessions.killSession({ name: 'a', provider: 'claude' }) })
    await act(async () => { answers.pop()!([at('a', '9')]) })
    expect(open).not.toHaveBeenCalled()
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/close'))).toBe(false)
    expect(said).toHaveBeenCalledWith('The session a has ended')
  })

  it('gives a click up when no answer comes', async () => {
    const failed = vi.spyOn(toast, 'error').mockReturnValue('id')
    const { result } = await openAgain([at('a', '1')])
    vi.useFakeTimers()
    const open = vi.fn()
    void result.current.sessions.whenCurrent('a', open)
    act(() => { vi.advanceTimersByTime(10_000) })
    expect(failed).toHaveBeenCalledTimes(1)
    await act(async () => { answers.pop()!([at('a', '1')]) })
    expect(open).not.toHaveBeenCalled()
  })
})
