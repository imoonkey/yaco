import { describe, expect, it } from 'vitest'
import { fieldMatch, matchAgentSessions, matchHistorySessions } from '../sessionSearch'
import type { AgentSession, HistorySession } from '../../types'

function liveSession(overrides: Partial<AgentSession>): AgentSession {
  return {
    name: 'claude-main',
    provider: 'claude',
    status: 'idle',
    project: 'yaco',
    summary: 'Planning task graph cleanup',
    ...overrides,
  }
}

function historySession(overrides: Partial<HistorySession>): HistorySession {
  return {
    id: 'hist-123456',
    provider: 'codex',
    title: 'Search sidebar polish',
    summary: 'Improved session list keyboard handling',
    created: '2026-06-07T10:00:00.000Z',
    modified: '2026-06-08T09:30:00.000Z',
    tokens: 12,
    gitBranch: 'task/session-search',
    cwd: '/base',
    liveSessionName: null,
    ...overrides,
  }
}

const filterAgentSessions = (sessions: AgentSession[], query: string) => matchAgentSessions(sessions, query).map(r => r.item)
const filterHistorySessions = (history: HistorySession[], query: string) => matchHistorySessions(history, query).map(r => r.item)

describe('matchAgentSessions', () => {
  it('returns every session for an empty query', () => {
    const sessions = [liveSession({ name: 'a' }), liveSession({ name: 'b' })]

    expect(filterAgentSessions(sessions, '   ')).toEqual(sessions)
    expect(matchAgentSessions(sessions, '   ').map(({ match }) => match)).toEqual([null, null])
  })

  it('matches live sessions by visible metadata case-insensitively', () => {
    const sessions = [
      liveSession({ name: 'claude-main', summary: 'Refactor backend watcher' }),
      liveSession({ name: 'codex-ui', provider: 'codex', status: 'processing', worktree: 'session-search' }),
    ]

    expect(filterAgentSessions(sessions, 'SESSION-search')).toEqual([sessions[1]])
  })

  it('does not match skipped-letter or typo queries', () => {
    const sessions = [
      liveSession({ name: 'codex-search', provider: 'codex', summary: 'Search sessions' }),
      liveSession({ name: 'claude-main', provider: 'claude', summary: 'Planning task graph cleanup' }),
      liveSession({ name: 'codex-ui', provider: 'codex', summary: 'Implement search UI' }),
    ]

    expect(filterAgentSessions(sessions, 'cdx ui')).toEqual([])
    expect(filterAgentSessions(sessions, 'codxe')).toEqual([])
    expect(filterAgentSessions(sessions, 'codex ui')).toEqual([sessions[2]])
  })

  it('requires all search terms to match one session', () => {
    const sessions = [
      liveSession({ name: 'codex-ui', provider: 'codex', status: 'idle', summary: 'Search sessions' }),
      liveSession({ name: 'codex-worker', provider: 'codex', status: 'processing', summary: 'Build docs' }),
    ]

    expect(filterAgentSessions(sessions, 'codex search idle')).toEqual([sessions[0]])
  })

  it('supports wildcard terms while preserving multi-term AND matching', () => {
    const sessions = [
      liveSession({ name: 'codex-ui', provider: 'codex', status: 'idle', summary: 'Search sessions' }),
      liveSession({ name: 'codex-worker', provider: 'codex', status: 'processing', summary: 'Build docs' }),
      liveSession({ name: 'claude-main', provider: 'claude', status: 'idle', summary: 'Search planning' }),
    ]

    expect(filterAgentSessions(sessions, 'codex-* idle')).toEqual([sessions[0]])
    expect(filterAgentSessions(sessions, 'codex-w?rker')).toEqual([sessions[1]])
  })

  it('supports slash-delimited and re-prefixed regex queries', () => {
    const sessions = [
      liveSession({ name: 'codex-ui', provider: 'codex', status: 'idle', summary: 'Search sessions' }),
      liveSession({ name: 'codex-worker', provider: 'codex', status: 'processing', summary: 'Build docs' }),
      liveSession({ name: 'claude-main', provider: 'claude', status: 'idle', summary: 'Search planning' }),
    ]

    expect(filterAgentSessions(sessions, '/codex-(ui|worker)/')).toEqual([sessions[0], sessions[1]])
    expect(filterAgentSessions(sessions, 're:claude.+idle')).toEqual([sessions[2]])
  })

  it('returns no matches for invalid regex queries without throwing', () => {
    const sessions = [
      liveSession({ name: 'codex-ui', provider: 'codex', status: 'idle', summary: 'Search sessions' }),
    ]

    expect(filterAgentSessions(sessions, '/codex-(/')).toEqual([])
  })

  it('returns match positions and a summary snippet for live session substring matches', () => {
    const session = liveSession({
      name: 'worker',
      summary: 'Investigating clipped session summaries before the frontend panel renders matching text near the end',
    })

    const result = matchAgentSessions([session], 'frontend')[0]
    expect(result?.item).toBe(session)

    const summary = fieldMatch(result?.match, 'summary')
    expect(summary?.text).toContain('frontend panel')
    expect([...summary?.positions ?? []].length).toBeGreaterThan(0)
    expect(result?.match?.snippet?.label).toBe('summary')
    expect(result?.match?.snippet?.text).toContain('frontend panel')
    expect([...result?.match?.snippet?.positions ?? []].length).toBeGreaterThan(0)
  })
})

describe('matchHistorySessions', () => {
  it('returns every history row for an empty query', () => {
    const history = [historySession({ id: 'a' }), historySession({ id: 'b' })]

    expect(filterHistorySessions(history, '')).toEqual(history)
  })

  it('matches history by title, summary, branch, and provider', () => {
    const history = [
      historySession({ id: 'codex-one', provider: 'codex', gitBranch: 'task/session-search' }),
      historySession({ id: 'claude-two', provider: 'claude', gitBranch: 'main', title: 'Voice formatter' }),
    ]

    expect(filterHistorySessions(history, 'codex session-search')).toEqual([history[0]])
  })

  it('matches live session handles for resumed history rows', () => {
    const history = [
      historySession({ id: 'old', liveSessionName: null, tokens: 7 }),
      historySession({ id: 'active', liveSessionName: 'codex-live-7' }),
    ]

    expect(filterHistorySessions(history, 'live-7')).toEqual([history[1]])
  })

  it('matches history substrings without score reordering', () => {
    const history = [
      historySession({ id: 'older', provider: 'codex', title: 'Codex search followup' }),
      historySession({ id: 'newer', provider: 'codex', title: 'Codex session search UI' }),
    ]

    expect(filterHistorySessions(history, 'codex search')).toEqual(history)
    expect(filterHistorySessions(history, 'cdx srch')).toEqual([])
  })

  it('supports wildcard and regex queries for history rows', () => {
    const history = [
      historySession({ id: 'hist-claude-main', provider: 'claude', gitBranch: 'main', title: 'Voice formatter' }),
      historySession({ id: 'hist-codex-one', provider: 'codex', gitBranch: 'task/session-search', title: 'Session history polish' }),
    ]

    expect(filterHistorySessions(history, 'hist-codex-* session-*')).toEqual([history[1]])
    expect(filterHistorySessions(history, '/voice\\s+formatter/')).toEqual([history[0]])
  })

  it('returns match positions and a live handle snippet for history matches', () => {
    const history = [
      historySession({ id: 'old', liveSessionName: null, tokens: 7 }),
      historySession({ id: 'active', liveSessionName: 'codex-live-7' }),
    ]

    const result = matchHistorySessions(history, 'live-7')[0]
    expect(result?.item).toBe(history[1])

    const liveHandle = fieldMatch(result?.match, 'liveSessionName')
    expect(liveHandle?.text).toBe('codex-live-7')
    expect(result?.match?.snippet?.label).toBe('live')
    expect(result?.match?.snippet?.text).toBe('codex-live-7')
  })

  it('prefers the strongest snippet field when multiple fields match', () => {
    const history = [
      historySession({
        title: 'Session history branch polish',
        summary: 'Refined branch-polish metadata handling',
        gitBranch: 'task/branch-polish',
      }),
    ]

    const result = matchHistorySessions(history, 'task branch')[0]
    expect(result?.match?.snippet?.label).toBe('branch')
    expect(result?.match?.snippet?.text).toBe('task/branch-polish')
  })
})

it('finds full-width and half-width signs with each other', () => {
  const sessions = [liveSession({ name: 'a', summary: '修复（移动端）：ＡＰＩ' }), liveSession({ name: 'b', summary: '修复(桌面)' })]
  const names = (query: string) => matchAgentSessions(sessions, query).map(r => r.item.name)
  expect(names('(移动端):api')).toEqual(['a'])
  expect(names('修复（桌面）')).toEqual(['b'])
  expect(names('修复（*')).toEqual(['a', 'b'])
  expect(names('re:修复（')).toEqual(['a'])
})

it('a full-width star is the sign itself, not a wildcard', () => {
  const sessions = [liveSession({ name: 'a', summary: '桌面' }), liveSession({ name: 'b', summary: '修＊桌面' }), liveSession({ name: 'c', summary: '修x桌面' })]
  expect(matchAgentSessions(sessions, '修＊桌?').map(r => r.item.name)).toEqual(['b'])
})
