// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'

const signals = vi.hoisted(() => new Map<string, () => void>())
vi.mock('../../hooks/useSSE', () => ({ useSSERefresh: (channel: string, refresh: () => void) => { signals.set(channel, refresh) }, addSSEListener: () => () => {} }))

import { WorkspaceProvider, type WorkspaceProviderProps } from '../WorkspaceProvider'
import { useWorkspaceCommands, useWorkspaceSelection, type WorkspaceCommands } from '../context'

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  // The folder lists of the file tree never come.
  vi.stubGlobal('fetch', vi.fn((url: string) => (url.includes('/children')
    ? new Promise(() => {})
    : Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]) }))))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const props = {
  projectName: 'p', projectPath: '/p', worktrees: [], activeWorktree: null, projects: [], activeProject: 'p',
  badgesByProject: {}, badgesBySession: {}, sessionWaits: new Map(),
  attentionTaskIds: { blocked: new Set<string>(), done: new Set<string>() }, projectSessionCounts: {},
  ackSession: () => {},
} as unknown as WorkspaceProviderProps

it('opens a file before the explorer has loaded its folders', async () => {
  let commands!: WorkspaceCommands
  let active: string | null = null
  function Probe() {
    commands = useWorkspaceCommands()
    active = useWorkspaceSelection().activeEditorTabId
    return null
  }
  render(<WorkspaceProvider {...props}><Probe /></WorkspaceProvider>)

  await act(async () => { commands.previewFile('src/deep/a.ts') })
  expect(active).toBe('src/deep/a.ts')
  await act(async () => { commands.openToSide('src/deep/b.ts') })
  expect(active).toBe('src/deep/b.ts')
})

it('moves a chat draft that another window wrote, also for a session that this one never saw', async () => {
  let sessions: object[] = []
  vi.stubGlobal('fetch', vi.fn((url: string) => (url.includes('/children')
    ? new Promise(() => {})
    : Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(url.startsWith('/api/sessions') ? sessions : []) }))))
  render(<WorkspaceProvider {...props}><i /></WorkspaceProvider>)
  await act(async () => {})
  // The other window saw `a` and wrote its draft.
  localStorage.setItem('yaco-session-ids', JSON.stringify({ a: { project: 'p', id: '1' } }))
  localStorage.setItem('yaco-chat-draft:a', 'my text')
  sessions = [{ name: 'b', createdAt: '1', provider: 'claude', status: 'idle', project: 'p', summary: '' }]
  await act(async () => { signals.get('sessions')!() })
  await vi.waitFor(() => expect(localStorage.getItem('yaco-session-ids')).toContain('"b"'))
  expect(localStorage.getItem('yaco-chat-draft:b')).toBe('my text')
  expect(localStorage.getItem('yaco-chat-draft:a')).toBeNull()
})

it('a terminal behind an editor tab is not on screen', async () => {
  const sessions = [{ name: 'a', createdAt: '1', provider: 'claude', status: 'idle', project: 'p', summary: '' }]
  vi.stubGlobal('fetch', vi.fn((url: string) => (url.includes('/children')
    ? new Promise(() => {})
    : Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(url.startsWith('/api/sessions') ? sessions : []) }))))
  let commands!: WorkspaceCommands
  let groupOfTerminal = ''
  function Probe() {
    commands = useWorkspaceCommands()
    groupOfTerminal = useWorkspaceSelection().activeGroupId
    return null
  }
  const report = vi.fn()
  render(<WorkspaceProvider {...props} onVisibilityReport={report}><Probe /></WorkspaceProvider>)
  await act(async () => {})
  await act(async () => { commands.clickSession('a') })
  await act(async () => { commands.clickSession('a') }) // Pinned: the file does not take its tab.
  expect(report.mock.lastCall![0]).toMatchObject({ attachedSession: 'a', terminalVisible: true })
  const group = groupOfTerminal
  await act(async () => { commands.previewFile('x.ts') })
  expect(groupOfTerminal).toBe(group)
  expect(report.mock.lastCall![0]).toMatchObject({ terminalVisible: false })
  await act(async () => { commands.clickSession('a') })
  expect(report.mock.lastCall![0]).toMatchObject({ terminalVisible: true })
})
