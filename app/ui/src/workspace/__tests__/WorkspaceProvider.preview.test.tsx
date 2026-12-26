// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, renderHook } from '@testing-library/react'

const signals = vi.hoisted(() => new Map<string, () => void>())
vi.mock('../../hooks/useSSE', () => ({ readFailed: () => {}, useSSERefresh: (channel: string, refresh: () => void) => { signals.set(channel, refresh) }, addSSEListener: () => () => {} }))

vi.mock('../../lib/offerCopy', () => ({ offerCopy: vi.fn() }))

import { toast } from 'sonner'
import { offerCopy } from '../../lib/offerCopy'
import type { AgentSession } from '../../types'
import { updateChatSession } from '../../chat/sessionStore'
import { compareKey, useCompareState } from '../compareState'
import { WorkspaceProvider, type WorkspaceProviderProps } from '../WorkspaceProvider'
import { useWorkspaceCommands, useWorkspaceEditorBuffers, useWorkspaceSelection, type WorkspaceCommands } from '../context'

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

describe('Show changes of a folder that is not in the list of worktrees', () => {
  const folder = '/p/.yaco/worktrees/a'
  const toastError = vi.spyOn(toast, 'error')
  const setup = (folder = '/p/.yaco/worktrees/a') => {
    toastError.mockClear()
    let commands!: WorkspaceCommands
    let answer = () => {}
    const onWorktreeSelect = vi.fn()
    const refreshWorktrees = () => new Promise<void>(resolve => { answer = resolve })
    function Probe() { commands = useWorkspaceCommands(); return null }
    const tree = (over: object) => <WorkspaceProvider {...props} onWorktreeSelect={onWorktreeSelect} refreshWorktrees={refreshWorktrees} {...over}><Probe /></WorkspaceProvider>
    const { rerender } = render(tree({}))
    act(() => commands.showChangesOf(folder, 'fixer'))
    expect(toastError).not.toHaveBeenCalled()
    return { onWorktreeSelect, show: (over: object) => rerender(tree(over)), asked: () => act(async () => answer()) }
  }
  it('opens them when the list has it, one time', async () => {
    const { onWorktreeSelect, show, asked } = setup()
    show({ worktrees: [{ id: folder }] })
    await asked()
    expect(onWorktreeSelect.mock.calls).toEqual([[folder]])
    expect(renderHook(() => useCompareState(compareKey('p', folder))).result.current.agent).toBe('fixer')
    expect(toastError).not.toHaveBeenCalled()
  })
  it('asks for the list first for a worktree in another folder of the project', async () => {
    const other = '/p/.claude/worktrees/x'
    const { onWorktreeSelect, show, asked } = setup(other)
    expect(onWorktreeSelect).not.toHaveBeenCalled()
    show({ worktrees: [{ id: '/p' }, { id: other }] })
    await asked()
    expect(onWorktreeSelect.mock.calls).toEqual([[other]])
  })
  it('opens the project itself when it has no git', async () => {
    const { onWorktreeSelect, asked } = setup('/p/src')
    await asked()
    expect(onWorktreeSelect.mock.calls).toEqual([[null]])
  })
  it.each([folder, '/p/.claude/worktrees/x'])('says so when a new list does not have %s', async (folder) => {
    const { onWorktreeSelect, asked } = setup(folder)
    await asked()
    expect(toastError).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(folder))
    expect(onWorktreeSelect).not.toHaveBeenCalled()
  })
  it('leaves a worktree that the user selected after the click', async () => {
    const { onWorktreeSelect, show, asked } = setup()
    show({ worktrees: [{ id: folder }, { id: '/p/b' }], activeWorktree: '/p/b' })
    await asked()
    expect(onWorktreeSelect).not.toHaveBeenCalled()
  })
})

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

it('an opened file asks for the focus only until the next act of the user, and not while they type', async () => {
  let commands!: WorkspaceCommands
  let asked: string | undefined
  function Probe() {
    commands = useWorkspaceCommands()
    asked = useWorkspaceEditorBuffers().jumpRequest?.path
    return <textarea />
  }
  const { container } = render(<WorkspaceProvider {...props}><Probe /></WorkspaceProvider>)
  await act(async () => { commands.openFile('a.ts') })
  expect(asked).toBe('a.ts')
  act(() => { window.dispatchEvent(new Event('pointerdown')) })
  expect(asked).toBeUndefined()
  container.querySelector('textarea')!.focus()
  await act(async () => { commands.openFile('b.ts') })
  expect(asked).toBeUndefined()
})

it.each([['gone'], [undefined]])('shows the task of a notification when its session is %s', async (sessionName) => {
  const { wantedTask } = await import('../../tasks/taskPlaces')
  let selection!: ReturnType<typeof useWorkspaceSelection>
  function Probe() { selection = useWorkspaceSelection(); return null }
  const clearAttachIntent = vi.fn()
  const attachIntent = { token: Date.now(), projectName: 'p', sessionName, taskId: `task-of-${sessionName}` }
  await act(async () => { render(<WorkspaceProvider {...props} attachIntent={attachIntent} clearAttachIntent={clearAttachIntent}><Probe /></WorkspaceProvider>) })
  expect(wantedTask('p')?.id).toBe(`task-of-${sessionName}`)
  expect(selection.focusTarget).toBe('tasks')
  expect(clearAttachIntent).toHaveBeenCalled()
})

it('moves a chat draft that another window wrote, also for a session that this one never saw', async () => {
  let sessions: object[] = []
  vi.stubGlobal('fetch', vi.fn((url: string) => (url.includes('/children')
    ? new Promise(() => {})
    : Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(url.startsWith('/api/sessions') ? sessions : []) }))))
  render(<WorkspaceProvider {...props}><i /></WorkspaceProvider>)
  await act(async () => {})
  // The other window saw `a` and wrote its draft.
  localStorage.setItem('yaco-session-ids-by-project', JSON.stringify({ p: { a: '1' } }))
  localStorage.setItem('yaco-chat-draft:a', 'my text')
  sessions = [{ name: 'b', createdAt: '1', provider: 'claude', status: 'idle', project: 'p', summary: '' }]
  await act(async () => { signals.get('sessions')!() })
  await vi.waitFor(() => expect(localStorage.getItem('yaco-session-ids-by-project')).toContain('"b"'))
  expect(localStorage.getItem('yaco-chat-draft:b')).toBe('my text')
  expect(localStorage.getItem('yaco-chat-draft:a')).toBeNull()
})

describe('a click on a row of the last known list', () => {
  const at = (name: string, createdAt: string) => ({ name, createdAt, provider: 'claude', status: 'idle', project: 'p', summary: '' }) as AgentSession
  let answer!: (sessions: AgentSession[], ok?: boolean) => Promise<void>
  let commands!: WorkspaceCommands
  let bindings!: Record<string, string>
  function Probe() {
    commands = useWorkspaceCommands()
    bindings = useWorkspaceSelection().terminalBindings
    return null
  }
  const shown = () => Object.values(bindings).filter(Boolean)

  /** The project was open with the sessions `a` and `b`, and opens again. */
  async function openAgain(project: string, before?: () => void) {
    vi.stubGlobal('fetch', vi.fn((url: string) => (url.startsWith('/api/sessions?')
      ? new Promise(resolve => { answer = (sessions, ok = true) => act(async () => { resolve({ ok, status: ok ? 200 : 500, json: async () => (ok ? sessions : { error: 'no' }) }) }) })
      : Promise.resolve({ ok: true, status: 200, json: async () => [] }))))
    const ui = <WorkspaceProvider {...props} projectName={project}><Probe /></WorkspaceProvider>
    const { unmount } = render(ui)
    await answer([at('a', '1'), at('b', '2')])
    if (before) act(before)
    unmount()
    render(ui)
  }

  it('waits for the list of now, and opens the session of the row by its new name', async () => {
    await openAgain('one')
    act(() => { commands.openRow(at('a', '1')) })
    expect(shown()).toEqual([])
    await answer([at('a-new', '1'), at('a', '9')])
    expect(shown()).toEqual(['a-new'])
  })

  it('opens nothing for a session that ended, also when its name is in use again', async () => {
    const said = vi.spyOn(toast, 'message').mockReturnValue('id')
    await openAgain('two')
    act(() => { commands.openRow(at('a', '1')) })
    await answer([at('a', '9')])
    expect(shown()).toEqual([])
    act(() => { commands.openRow(at('b', '2')) })
    expect(shown()).toEqual([])
    expect(said.mock.calls.map(([text]) => text)).toEqual(['The session a has ended', 'The session b has ended'])
  })

  it('uses the terminal that already shows the session under its old name', async () => {
    await openAgain('three', () => commands.openRow(at('a', '1')))
    expect(shown()).toEqual(['a'])
    act(() => { commands.openRow(at('a', '1')) })
    await answer([at('a-new', '1')])
    expect(shown()).toEqual(['a-new'])
  })

  it('only the last click counts, and another act of the user takes it back', async () => {
    await openAgain('four')
    act(() => { commands.openRow(at('a', '1'), true) })
    act(() => { commands.openRow(at('b', '2'), true) })
    await answer([at('a', '1'), at('b', '2')])
    expect(shown()).toEqual(['b'])
    cleanup()

    await openAgain('five')
    act(() => { commands.openRow(at('a', '1')) })
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x' })) })
    await answer([at('a', '1')])
    expect(shown()).toEqual([])
  })

  it('of two session keys the second one counts', async () => {
    const onKey = (e: KeyboardEvent) => commands.openRow(e.key === '1' ? at('a', '1') : at('b', '2'))
    window.addEventListener('keydown', onKey, true) // As the workspace: before the listener of the held row.
    try {
      await openAgain('seven')
      for (const key of ['1', '2']) act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key })) })
      await answer([at('a', '1'), at('b', '2')])
      expect(shown()).toEqual(['b'])
    } finally {
      window.removeEventListener('keydown', onKey, true)
    }
  })

  it('says it at once when the list cannot be read', async () => {
    const failed = vi.spyOn(toast, 'error').mockReturnValue('id')
    await openAgain('six')
    act(() => { commands.openRow(at('a', '1')) })
    await answer([], false)
    expect(failed.mock.calls[0]?.[0]).toBe('Failed to open a: no')
    expect(shown()).toEqual([])
  })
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

describe('the pane of a session that is gone', () => {
  const row = (createdAt: string) => ({ name: 'a', createdAt, provider: 'claude', status: 'idle', project: 'p', summary: '' })
  let sessions: object[]
  let lost: boolean | null
  let shown: string[]
  const look = async () => {
    await act(async () => { signals.get('sessions')!() })
    await act(async () => { await new Promise(done => setTimeout(done)) })
  }
  const open = async () => {
    let commands!: WorkspaceCommands
    function Probe() {
      commands = useWorkspaceCommands()
      shown = Object.values(useWorkspaceSelection().terminalBindings).filter(Boolean)
      return null
    }
    render(<WorkspaceProvider {...props}><Probe /></WorkspaceProvider>)
    await act(async () => {})
    return commands
  }
  beforeEach(async () => {
    sessions = [row('1')]
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url.includes('/children')) return new Promise(() => {})
      if (url.startsWith('/api/sessions/lost')) return lost === null ? Promise.reject(new Error('no server')) : Promise.resolve({ ok: true, status: 200, json: async () => ({ lost: lost && url.endsWith('=1') }) })
      return Promise.resolve({ ok: true, status: 200, json: async () => (url.startsWith('/api/sessions') ? sessions : []) })
    }))
    const commands = await open()
    await act(async () => { commands.clickSession('a') })
    await act(async () => { commands.clickSession('a') })
    expect(shown).toEqual(['a'])
    sessions = []
  })

  it('closes when the session ended', async () => {
    lost = false
    await look()
    expect(shown).toEqual(['a'])
    await look()
    expect(shown).toEqual([])
  })

  it.each([true, null])('stays while a crash took the session, also after a reload (lost: %s)', async (value) => {
    lost = value
    for (let i = 0; i < 4; i++) await look()
    expect(shown).toEqual(['a'])
    cleanup()
    await open()
    await look()
    await look()
    expect(shown).toEqual(['a'])

    sessions = [row('2')]
    await look()
    expect(shown).toEqual(['a'])
    // The one that came back ends as any other.
    lost = true
    sessions = []
    await look()
    await look()
    expect(shown).toEqual([])
  })

  it('offers the draft of an ended session one time', async () => {
    vi.mocked(offerCopy).mockClear()
    act(() => updateChatSession('a', () => ({ draft: 'mine' })))
    lost = true
    for (let i = 0; i < 4; i++) await look()
    expect(offerCopy).not.toHaveBeenCalled()
    lost = false
    for (let i = 0; i < 5; i++) await look()
    expect(offerCopy).toHaveBeenCalledTimes(1)
    act(() => updateChatSession('a', () => ({ draft: '' })))
  })

  it('closes when the session did not come back', async () => {
    lost = true
    for (let i = 0; i < 3; i++) await look()
    lost = false
    await look()
    expect(shown).toEqual([])
  })
})
