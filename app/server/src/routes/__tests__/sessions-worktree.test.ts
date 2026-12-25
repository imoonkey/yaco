import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock all session dependencies — we only care about worktree enrichment
vi.mock('../../lib/agent', () => ({
  readSessionsFromStateFiles: vi.fn(),
  readAllSessionsFromStateFiles: vi.fn(),
  closeAgentSession: vi.fn(),
  renameAgentSession: vi.fn(),
  sendToSession: vi.fn(),
  startAgentSession: vi.fn(),
}))

vi.mock('../../lib/projects', () => ({
  loadProjects: vi.fn(() => Promise.resolve([
    { name: 'my-project', path: '/home/user/my-project' },
    { name: 'nested', path: '/home/user/my-project/sub' },
  ])),
}))

vi.mock('../../lib/session-summary', () => ({
  resolveSessionSummaries: vi.fn(() => new Map()),
  summaryEpoch: () => 7,
}))

vi.mock('../../lib/terminal', () => ({
  listShellSessions: vi.fn(() => []),
  closeShellSession: vi.fn(),
  startShellSession: vi.fn(),
}))

vi.mock('../../lib/history', () => ({
  getHistory: vi.fn(),
}))

// Use real extractWorktreeSlug — that's what we're testing
const { closeAgentSession, readAllSessionsFromStateFiles } = await import('../../lib/agent')
const { YacoCommandError } = await import('../../lib/yaco-cli')
const { startShellSession } = await import('../../lib/terminal')
const { resolveSessionSummaries } = await import('../../lib/session-summary')
const { sessionRoutes } = await import('../sessions')

const mockReadAll = readAllSessionsFromStateFiles as ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.clearAllMocks()
})

it('GET /counts gives the active and total sessions of each project', async () => {
  mockReadAll.mockReturnValue([
    { name: 'a', project: 'x', status: 'blocked' },
    { name: 'b', project: 'x', status: 'idle' },
    { name: 'c', project: 'y', status: 'idle' },
  ])
  const res = await sessionRoutes.request('/counts')
  expect(await res.json()).toEqual({ x: { active: 1, total: 2 }, y: { active: 0, total: 1 } })
})

it('POST /:handle/close gives the reason of a refused kill', async () => {
  vi.mocked(closeAgentSession).mockRejectedValue(new YacoCommandError('agent kill', { code: 'CONFLICT', message: 'the agent runs on another tmux server' }))
  const res = await sessionRoutes.request('/none/close', { method: 'POST' })
  expect(res.status).toBe(409)
  expect(await res.json()).toMatchObject({ error: 'the agent runs on another tmux server', code: 'CONFLICT' })
})

it.each([
  ['/home/user/my-project/src', 'my-project'],
  ['/home/user/my-project/sub/src', 'nested'],
  ['/tmp/elsewhere/', 'elsewhere'],
])('POST /start gives a shell in %s to the project %s', async (cwd, project) => {
  await sessionRoutes.request('/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'shell', cwd }) })
  expect(startShellSession).toHaveBeenCalledWith(cwd, project, undefined)
})

it('GET / gives the last words of an idle agent without Markdown, and a command as it is', async () => {
  const row = { provider: 'claude', project: 'my-project', projectPath: '/home/user/my-project', sessionPath: '/home/user/my-project' }
  mockReadAll.mockReturnValue([
    { ...row, name: 'a', status: 'idle', notice: '## Done **All** tests pass in `a.ts`' },
    { ...row, name: 'b', status: 'blocked', notice: 'Bash: ls **/*.ts | wc' },
    { ...row, name: 'c', status: 'idle' },
  ])
  const rows = await (await sessionRoutes.request('/')).json()
  expect(rows.map((r: { notice?: string }) => r.notice)).toEqual(['Done All tests pass in a.ts', 'Bash: ls **/*.ts | wc', undefined])
})

describe('GET / — worktree extraction', () => {
  it('adds worktree field for sessions inside the resolved worktree container', async () => {
    mockReadAll.mockReturnValue([
      {
        name: 'agent-1',
        provider: 'claude',
        status: 'idle',
        project: 'my-project',
        projectPath: '/home/user/my-project',
        sessionPath: '/home/user/my-project/.yaco/worktrees/feat-auth/src',
        sessionId: 'sid-1',
        pid: 100,
      },
    ])

    const res = await sessionRoutes.request('/')
    expect(res.status).toBe(200)
    const json = await res.json()

    expect(json[0].worktree).toBe('feat-auth')
  })

  it('has no worktree field for sessions not in .yaco/worktrees/', async () => {
    mockReadAll.mockReturnValue([
      {
        name: 'agent-2',
        provider: 'claude',
        status: 'idle',
        project: 'my-project',
        projectPath: '/home/user/my-project',
        sessionPath: '/home/user/my-project',
        sessionId: 'sid-2',
        pid: 200,
      },
    ])

    const res = await sessionRoutes.request('/')
    expect(res.status).toBe(200)
    const json = await res.json()

    expect(json[0].worktree).toBeUndefined()
  })

  it('extracts correct slug from various worktree paths', async () => {
    mockReadAll.mockReturnValue([
      {
        name: 'a1',
        provider: 'claude',
        status: 'idle',
        project: 'my-project',
        projectPath: '/home/user/my-project',
        sessionPath: '/home/user/my-project/.yaco/worktrees/fix-bug',
        sessionId: 's1',
        pid: 1,
      },
      {
        name: 'a2',
        provider: 'codex',
        status: 'idle',
        project: 'my-project',
        projectPath: '/home/user/my-project',
        sessionPath: '/home/user/my-project/regular-path',
        sessionId: 's2',
        pid: 2,
      },
      {
        name: 'a3',
        provider: 'claude',
        status: 'idle',
        project: 'my-project',
        projectPath: '/home/user/my-project',
        sessionPath: '/home/user/my-project/.yaco/worktrees/refactor-api/deep/nested',
        sessionId: 's3',
        pid: 3,
      },
    ])

    const res = await sessionRoutes.request('/')
    const json = await res.json()

    expect(json[0].worktree).toBe('fix-bug')
    expect(json[1].worktree).toBeUndefined()
    expect(json[2].worktree).toBe('refactor-api')
  })

  it('passes arbitrary catalog-backed provider ids through unchanged', async () => {
    mockReadAll.mockReturnValue([
      {
        name: 'g1',
        provider: 'gemini',
        status: 'idle',
        project: 'my-project',
        projectPath: '/home/user/my-project',
        sessionPath: '/home/user/my-project',
        sessionId: 'sid-g',
        pid: 300,
      },
    ])

    const res = await sessionRoutes.request('/')
    const json = await res.json()

    expect(json[0].provider).toBe('gemini')
  })
})

it('GET / shows requests during a read the change that came before them, with one more read', async () => {
  const session = { name: 'a', provider: 'claude', project: 'my-project', projectPath: '/home/user/my-project', sessionPath: '/home/user/my-project', sessionId: 's', pid: 1 }
  let release = () => {}
  vi.mocked(resolveSessionSummaries).mockReturnValueOnce(new Promise(resolve => { release = () => resolve(new Map()) }))
  const statusOf = async () => (await (await sessionRoutes.request('/')).json())[0].status

  mockReadAll.mockReturnValue([{ ...session, status: 'processing' }])
  const early = statusOf()
  await vi.waitFor(() => expect(resolveSessionSummaries).toHaveBeenCalled())
  expect(resolveSessionSummaries).toHaveBeenCalledWith(expect.anything(), 7)
  mockReadAll.mockReturnValue([{ ...session, status: 'idle' }])
  const later = [statusOf(), statusOf(), statusOf()]
  await new Promise(resolve => setTimeout(resolve, 20)) // The requests reach the route.
  release()
  expect(await early).toBe('processing')
  expect(await Promise.all(later)).toEqual(['idle', 'idle', 'idle'])
  expect(mockReadAll).toHaveBeenCalledTimes(2)
})
