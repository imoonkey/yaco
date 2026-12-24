// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'

vi.mock('../../hooks/useSSE', () => ({ useSSERefresh: () => {}, addSSEListener: () => () => {} }))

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

it('opens a file before the explorer has loaded its folders', async () => {
  let commands!: WorkspaceCommands
  let active: string | null = null
  function Probe() {
    commands = useWorkspaceCommands()
    active = useWorkspaceSelection().activeEditorTabId
    return null
  }
  const props = {
    projectName: 'p', projectPath: '/p', worktrees: [], activeWorktree: null, projects: [], activeProject: 'p',
    badgesByProject: {}, badgesBySession: {}, readySessionKeys: new Set<string>(),
    attentionTaskIds: { blocked: new Set<string>(), done: new Set<string>() }, projectSessionCounts: {},
    ackSession: () => {},
  } as unknown as WorkspaceProviderProps
  render(<WorkspaceProvider {...props}><Probe /></WorkspaceProvider>)

  await act(async () => { commands.previewFile('src/deep/a.ts') })
  expect(active).toBe('src/deep/a.ts')
  await act(async () => { commands.openToSide('src/deep/b.ts') })
  expect(active).toBe('src/deep/b.ts')
})
