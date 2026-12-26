// @vitest-environment jsdom
//
// TerminalPanel isolation test — render the BODY inside a mock provider and assert
// its instance-aware behavior (design: VSCode Tab Groups / vt-bodies):
//   - unbound instance → the attach placeholder, no header/terminal (the ONLY idle
//     state) — closability lives in the GROUP tab bar, not here
//   - bound instance (desktop) → the lazy terminal with NO body header (the group
//     tab bar owns the session name + close/split), wired to the right
//     session/project/provider
//   - terminal close / disconnect → closePane(instanceId); the session is NOT
//     killed (closePane === closeGroupTab; the session keeps running)
//   - interaction / body mousedown → focusPane('terminal', instanceId)
//   - terminalSend consumed IFF its routed instanceId matches this pane
//   - no DESKTOP mic (global voice control owns it); MOBILE keeps a slim header
//     (provider icon + session name + the per-pane mic), no group tab bar there
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { setAgentView } from '../../../chat/agentView'
import { TerminalPanel, terminalPanelDef } from '../TerminalPanel'
import { PanelInstanceProvider, type Parked } from '../../panelInstance'
import {
  WorkspaceEnvContext, WorkspaceSelectionContext,
  WorkspaceDataContext, WorkspaceLayoutContext, WorkspaceCommandsContext, WorkspaceVoiceContext,
  DEFAULT_WORKSPACE_VOICE,
  type WorkspaceEnv, type WorkspaceSelection,
  type WorkspaceData, type WorkspaceLayoutContextValue, type WorkspaceCommands,
  type WorkspaceVoiceSurface, type InsertRequest,
} from '../../context'

vi.mock('../../../chat/ChatView', () => ({
  ChatView: (props: { session: { name: string }; passive?: boolean; ended?: boolean; onContinue?: () => Promise<void> }) => (
    <div data-testid="mock-chat" data-ended={props.ended} data-session={props.session.name} data-passive={props.passive}>
      <button type="button" onClick={() => void props.onContinue?.()}>continue</button>
    </div>
  ),
}))

// Stub the lazy, xterm-backed Terminal so the panel mounts in jsdom. The stub
// surfaces its props/callbacks so the test can assert the panel wires them.
const socket = vi.hoisted(() => ({ disconnect: undefined as (() => void) | undefined }))
vi.mock('../../../components/Terminal', () => ({
  Terminal: (props: {
    sessionName: string
    projectName?: string
    provider?: string
    onInteract?: () => void
    onFocus?: () => void
    visible?: boolean
    takesFocus?: boolean | 'unless-typing'
    focused?: boolean
    startInput?: string
    onCloseRequest?: () => void
    onDisconnect?: () => void
    onAttach?: () => void
    sendText?: string | null
    sendTextKey?: number
  }) => { socket.disconnect = props.onDisconnect; return (
    <div
      data-testid="mock-terminal"
      data-session={props.sessionName}
      data-project={props.projectName ?? ''}
      data-provider={props.provider ?? ''}
      data-visible={String(props.visible)}
      data-takes-focus={String(props.takesFocus)}
      data-focused={String(props.focused)}
      data-start-input={props.startInput}
      data-sendtext={props.sendText ?? ''}
    >
      <button type="button" onClick={() => props.onCloseRequest?.()}>close</button>
      <button type="button" onClick={() => props.onDisconnect?.()}>disconnect</button>
      <button type="button" onClick={() => props.onAttach?.()}>attach</button>
      <button type="button" onClick={() => props.onInteract?.()}>interact</button>
      <button type="button" onClick={() => props.onFocus?.()}>focus</button>
    </div>
  ) },
}))

// jsdom has no matchMedia; the agent view asks it for the viewport class.
vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))

afterEach(cleanup)

type RoutedSend = (InsertRequest & { instanceId?: string }) | null

type MockOpts = {
  // The pane's instance identity. Defaults to a SECONDARY id so every assertion
  // proves the instance id is threaded (not a hardcoded 'terminal').
  instanceId?: string
  /** False for a hidden tab of a group. */
  visible?: boolean
  focusedPane?: { kind: string; instanceId: string; passive?: true }
  activeGroupId?: string
  // terminalBindings[instanceId]; '' (default unbound when omitted) → placeholder.
  binding?: string
  sessions?: Array<{ name: string; provider: string; sessionId?: string; sessionPath?: string; createdAt?: string; summary?: string; isNameMade?: true }>
  launching?: string[]
  parked?: Parked
  isMobile?: boolean
  terminalSend?: RoutedSend
  chatVoice?: WorkspaceVoiceSurface['chat']
  closePane?: (id: string) => void
  focusPane?: (kind: string, id: string) => void
  pinTab?: (id: string) => void
}

function panel(opts: MockOpts) {
  const {
    instanceId = 'terminal:2',
    visible = true,
    focusedPane = { kind: 'editor', instanceId: 'editor' },
    activeGroupId = 'group:1',
    binding,
    sessions = [{ name: 'claude-1', provider: 'claude' }],
    launching = [],
    parked,
    isMobile = false,
    terminalSend = null,
    chatVoice = DEFAULT_WORKSPACE_VOICE.chat,
    closePane = vi.fn(),
    focusPane = vi.fn(),
    pinTab = vi.fn(),
  } = opts
  // Omitted binding → bound to 'claude-1'; an explicit '' → unbound placeholder.
  const bound = binding === undefined ? 'claude-1' : binding

  const env = {
    project: { name: 'demo', path: '/demo', effectivePath: '/demo' },
    worktrees: [],
    viewport: { isMobile, isLandscape: false, isTouch: false },
  } as unknown as WorkspaceEnv
  const selection = {
    terminalBindings: bound ? { [instanceId]: bound } : {},
    focusedPane,
    activeGroupId,
  } as unknown as WorkspaceSelection
  const group = (id: string, tabs: object[]) => ({ basis: 1, node: { kind: 'tabs', id, tabs, activeTab: '' } })
  const layout = {
    panelLayout: { desktop: { kind: 'split', id: 'root', children: [
      group('group:1', [{ kind: 'terminal', instanceId }]), group('group:empty', []),
      group('group:other', [{ kind: 'editor', instanceId: 'editor', tabId: 'a.ts' }, { kind: 'terminal', instanceId: 'terminal' }]),
    ] } },
  } as unknown as WorkspaceLayoutContextValue
  const data = { sessions: { projectSessions: sessions, launching: new Map(launching.map(name => [name, 'held'])), renaming: new Map() } } as unknown as WorkspaceData
  const commands = { closePane, focusPane, pinTab } as unknown as WorkspaceCommands
  const voice: WorkspaceVoiceSurface = { ...DEFAULT_WORKSPACE_VOICE, terminalSend, chat: chatVoice }

  const wrap = (ui: ReactNode) => (
    <WorkspaceEnvContext.Provider value={env}>
      <WorkspaceDataContext.Provider value={data}>
        <WorkspaceSelectionContext.Provider value={selection}>
          <WorkspaceLayoutContext.Provider value={layout}>
          <WorkspaceCommandsContext.Provider value={commands}>
            <WorkspaceVoiceContext.Provider value={voice}>
              <PanelInstanceProvider value={{ type: 'terminal', instanceId, visible, parked }}>
                {ui}
              </PanelInstanceProvider>
            </WorkspaceVoiceContext.Provider>
          </WorkspaceCommandsContext.Provider>
          </WorkspaceLayoutContext.Provider>
        </WorkspaceSelectionContext.Provider>
      </WorkspaceDataContext.Provider>
    </WorkspaceEnvContext.Provider>
  )

  return { element: wrap(<TerminalPanel />), instanceId, closePane, focusPane, pinTab }
}

function renderTerminalPanel(opts: MockOpts = {}) {
  const { element, ...rest } = panel(opts)
  const utils = render(element)
  return { ...utils, ...rest, update: (next: MockOpts) => utils.rerender(panel({ ...opts, ...next }).element) }
}

describe('TerminalPanel — unbound instance', () => {
  it('renders the attach placeholder as the only idle state — no header/terminal', () => {
    renderTerminalPanel({ binding: '' })
    expect(screen.getByText('Select a session to attach terminal')).toBeTruthy()
    expect(screen.queryByTestId('mock-terminal')).toBeNull()
    expect(screen.queryByText('claude-1')).toBeNull()
    // Closability lives in the group tab bar — the body has no header at all.
    expect(screen.queryByLabelText('Split terminal')).toBeNull()
    expect(screen.queryByLabelText('Close terminal')).toBeNull()
  })
})

describe('TerminalPanel — bound instance (desktop)', () => {
  it('renders the terminal body with NO header — name/close/split live in the group tab bar', async () => {
    const { container } = renderTerminalPanel()
    await screen.findByTestId('mock-terminal')
    // The session name + provider icon + close/split are the GROUP tab bar's job —
    // the desktop body is pure terminal, no header chrome.
    expect(screen.queryByText('claude-1')).toBeNull()
    expect(container.querySelector('img[src="/claude-code-symbol.svg"]')).toBeNull()
    expect(screen.queryByLabelText('Split terminal')).toBeNull()
    expect(screen.queryByLabelText('Close terminal')).toBeNull()
    // Desktop voice is the global control — no per-pane mic here.
    expect(screen.queryByRole('button', { name: 'Start voice recording' })).toBeNull()
  })

  it('lazy-loads the terminal wired to the bound session/project/provider', async () => {
    renderTerminalPanel()
    const term = await screen.findByTestId('mock-terminal')
    expect(term.getAttribute('data-session')).toBe('claude-1')
    expect(term.getAttribute('data-project')).toBe('demo')
    expect(term.getAttribute('data-provider')).toBe('claude')
  })

  describe('parked, after its tab went', () => {
    const own = [{ name: 'claude-1', provider: 'claude', sessionId: 'id-1', createdAt: 'at-1' }]
    const park = async () => {
      const end = vi.fn()
      const { update, closePane } = renderTerminalPanel({ sessions: own })
      const term = await screen.findByTestId('mock-terminal')
      const parked = { binding: '', visible: false, parked: { session: 'claude-1', end } }
      update({ sessions: own, ...parked })
      return { end, term, closePane, update: (next: MockOpts) => update({ sessions: own, ...parked, ...next }) }
    }

    it('keeps its terminal, hidden', async () => {
      const { end, term } = await park()
      expect(screen.getByTestId('mock-terminal')).toBe(term)
      expect(term.dataset.visible).toBe('false')
      expect(end).not.toHaveBeenCalled()
    })

    it('ends with its connection, and closes no tab', async () => {
      const { end, closePane } = await park()
      fireEvent.click(screen.getByText('disconnect'))
      expect(end).toHaveBeenCalled()
      expect(closePane).not.toHaveBeenCalled()
    })

    it('ends when it was disconnected before its tab went, so that a click makes a new one', async () => {
      const end = vi.fn()
      const { update } = renderTerminalPanel({ sessions: own })
      await screen.findByTestId('mock-terminal')
      fireEvent.click(screen.getByText('disconnect'))
      update({ sessions: own, binding: '', visible: false, parked: { session: 'claude-1', end } })
      expect(end).toHaveBeenCalled()
    })

    it('takes no dictated text and no focus for the tab that has its instance id now', async () => {
      const { term, update } = await park()
      update({ terminalSend: { text: 'dictated', key: 1, instanceId: 'terminal:2' }, focusedPane: { kind: 'terminal', instanceId: 'terminal:2' } })
      expect(term.dataset.sendtext).toBe('')
      expect(term.dataset.focused).toBe('false')
    })

    it.each([
      ['its session has gone', []],
      ['another session has its name', [{ ...own[0], createdAt: 'at-2' }]],
    ])('ends when %s', async (_, sessions) => {
      const { end, update } = await park()
      update({ sessions })
      expect(end).toHaveBeenCalled()
    })

    it('stays when its session starts a new conversation', async () => {
      const { end, update } = await park()
      update({ sessions: [{ ...own[0], sessionId: 'id-2' }] })
      expect(end).not.toHaveBeenCalled()
    })

    it('ends in the chat view', async () => {
      const { end } = await park()
      act(() => setAgentView('chat'))
      expect(end).toHaveBeenCalled()
      act(() => setAgentView('terminal'))
    })
  })

  it('holds the input while the provider of its session starts', async () => {
    const { update } = renderTerminalPanel({ launching: ['claude-1'] })
    const term = await screen.findByTestId('mock-terminal')
    expect(term.dataset.startInput).toBe('held')
    update({ launching: ['claude-2'] })
    expect(term.dataset.startInput).toBeUndefined()
  })

  it('closes the pane (session keeps running) on terminal close and disconnect', async () => {
    const { closePane, instanceId } = renderTerminalPanel()
    await screen.findByTestId('mock-terminal')

    fireEvent.click(screen.getByText('close'))
    fireEvent.click(screen.getByText('disconnect'))
    await vi.waitFor(() => expect(closePane).toHaveBeenCalledTimes(2))
    expect(closePane).toHaveBeenCalledWith(instanceId)
  })

  it('closes also when the answer is there before the next render', async () => {
    const { closePane } = renderTerminalPanel()
    await screen.findByTestId('mock-terminal')
    socket.disconnect!() // As from a socket, with no event of React around it.
    await vi.waitFor(() => expect(closePane).toHaveBeenCalledTimes(1))
  })

  it('stays when a crash took the session, and attaches again when it is back', async () => {
    localStorage.setItem('yaco-session-ids-by-project', JSON.stringify({ demo: { 'claude-1': '1' } }))
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ lost: true }) })))
    const at = (createdAt: string) => [{ name: 'claude-1', provider: 'claude', createdAt }]
    const { closePane, update } = renderTerminalPanel({ sessions: at('1') })
    const before = await screen.findByTestId('mock-terminal')
    await act(async () => { fireEvent.click(screen.getByText('disconnect')) })
    expect(closePane).not.toHaveBeenCalled()
    update({ sessions: [] })
    expect(screen.getByTestId('mock-terminal')).toBe(before)
    update({ sessions: at('2') })
    expect(screen.getByTestId('mock-terminal')).not.toBe(before)
    const end = vi.fn()
    update({ sessions: at('2'), binding: '', visible: false, parked: { session: 'claude-1', end } })
    expect(end).not.toHaveBeenCalled()
    localStorage.clear()
  })

  it.each([{ binding: 'other' }, { sessions: [{ name: 'claude-1', provider: 'claude', createdAt: '2' }] }])('does not close the session that the pane shows when the answer comes: %o', async (next) => {
    localStorage.setItem('yaco-session-ids-by-project', JSON.stringify({ demo: { 'claude-1': '1' } }))
    let answer = () => {}
    vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => { answer = () => resolve({ ok: true, status: 200, json: async () => ({ lost: false }) }) })))
    const { closePane, update } = renderTerminalPanel({ sessions: [{ name: 'claude-1', provider: 'claude', createdAt: '1' }] })
    await screen.findByTestId('mock-terminal')
    fireEvent.click(screen.getByText('disconnect'))
    update(next)
    await act(async () => answer())
    expect(closePane).not.toHaveBeenCalled()
    localStorage.clear()
  })

  it('keeps its terminal when an agent starts in its shell, and when it ends', async () => {
    const shell = [{ name: 'claude-1', provider: 'shell', createdAt: '1' }]
    const { update } = renderTerminalPanel({ sessions: shell })
    const before = await screen.findByTestId('mock-terminal')
    for (const sessions of [[{ name: 'claude-1', provider: 'claude', createdAt: '2' }], shell]) {
      update({ sessions })
      expect(screen.getByTestId('mock-terminal')).toBe(before)
    }
  })

  it('attaches again when a crash brings a shell back in place of its agent', async () => {
    localStorage.setItem('yaco-session-ids-by-project', JSON.stringify({ demo: { 'claude-1': '2' } }))
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ lost: true }) })))
    const { update } = renderTerminalPanel({ sessions: [{ name: 'claude-1', provider: 'claude', createdAt: '2' }] })
    const before = await screen.findByTestId('mock-terminal')
    await act(async () => { fireEvent.click(screen.getByText('disconnect')) })
    update({ sessions: [] })
    update({ sessions: [{ name: 'claude-1', provider: 'shell', createdAt: '3' }] })
    expect(screen.getByTestId('mock-terminal')).not.toBe(before)
    localStorage.clear()
  })

  it('a terminal that attached again is no longer a disconnected one', async () => {
    localStorage.setItem('yaco-session-ids-by-project', JSON.stringify({ demo: { 'claude-1': '1' } }))
    let answer = () => {}
    vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => { answer = () => resolve({ ok: true, status: 200, json: async () => ({ lost: false }) }) })))
    const { closePane, update } = renderTerminalPanel({ sessions: [{ name: 'claude-1', provider: 'shell', createdAt: '1' }] })
    const before = await screen.findByTestId('mock-terminal')
    fireEvent.click(screen.getByText('disconnect'))
    fireEvent.click(screen.getByText('attach'))
    await act(async () => answer())
    expect(closePane).not.toHaveBeenCalled()
    update({ sessions: [{ name: 'claude-1', provider: 'claude', createdAt: '2' }] })
    expect(screen.getByTestId('mock-terminal')).toBe(before)
    localStorage.clear()
  })

  it('a shell that is gone keeps its terminal, also in the chat view', async () => {
    setAgentView('chat')
    const { update } = renderTerminalPanel({ sessions: [{ name: 'claude-1', provider: 'shell' }] })
    await screen.findByTestId('mock-terminal')
    update({ sessions: [] })
    expect(screen.getByTestId('mock-terminal')).toBeTruthy()
    expect(screen.queryByTestId('mock-chat')).toBeNull()
    setAgentView('terminal')
  })

  it('Continue in the chat of a session that is gone opens its conversation again, with its name', async () => {
    setAgentView('chat')
    const posted = vi.fn(async (..._: [string, RequestInit?]) => new Response(JSON.stringify({ name: 'claude-1', folderGone: false }), { headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', posted)
    try {
      const { update } = renderTerminalPanel({ sessions: [{ name: 'claude-1', provider: 'claude', sessionId: 'c1', sessionPath: '/demo/a' }] })
      await screen.findByTestId('mock-chat')
      update({ sessions: [] })
      await act(async () => { fireEvent.click(screen.getByText('continue')) })
      expect(posted.mock.calls.map(([url, init]) => [url, JSON.parse(String(init?.body))])).toEqual([
        ['/api/sessions/start', { provider: 'claude', name: 'claude-1', cwd: '/demo/a', resumeId: 'c1' }]])
    } finally {
      setAgentView('terminal')
    }
  })

  it('routes focus to this terminal instance AND pins its tab (preview→pinned) on interaction and body mousedown', async () => {
    const { focusPane, pinTab, instanceId } = renderTerminalPanel()
    const term = await screen.findByTestId('mock-terminal')

    fireEvent.click(screen.getByText('interact')) // onInteract
    fireEvent.mouseDown(term) // bubbles to the terminal body's onMouseDown

    expect(focusPane).toHaveBeenCalledTimes(2)
    expect(focusPane).toHaveBeenCalledWith('terminal', instanceId)
    // FIX A: a genuine interaction with a previewed terminal promotes it to pinned
    // (clears preview), mirroring the editor's promote-on-edit.
    expect(pinTab).toHaveBeenCalledTimes(2)
    expect(pinTab).toHaveBeenCalledWith(instanceId)
  })

  it('FIX A: focus (mount/auto-focus) routes focus WITHOUT pinning — a preview terminal survives its own focus', async () => {
    const { focusPane, pinTab, instanceId } = renderTerminalPanel()
    await screen.findByTestId('mock-terminal')

    // onFocus stands in for the xterm's programmatic `term.focus()` on mount: it must
    // mark the pane focused but NEVER pin, or the freshly-created preview terminal
    // would be promoted to pinned the instant it appears (the FIX A regression).
    fireEvent.click(screen.getByText('focus'))
    expect(focusPane).toHaveBeenCalledWith('terminal', instanceId)
    expect(pinTab).not.toHaveBeenCalled()
  })
})

describe('TerminalPanel — terminalSend instance gating', () => {
  it('consumes terminalSend when its routed instanceId matches this pane', async () => {
    renderTerminalPanel({
      instanceId: 'terminal:2',
      terminalSend: { text: 'hello', key: 7, instanceId: 'terminal:2' },
    })
    const term = await screen.findByTestId('mock-terminal')
    expect(term.getAttribute('data-sendtext')).toBe('hello')
  })

  it('ignores terminalSend routed to a different instance', async () => {
    renderTerminalPanel({
      instanceId: 'terminal:2',
      terminalSend: { text: 'hello', key: 7, instanceId: 'terminal' },
    })
    const term = await screen.findByTestId('mock-terminal')
    expect(term.getAttribute('data-sendtext')).toBe('')
  })
})

describe('TerminalPanel — mobile', () => {
  it('the title stays the task while the pane waits after a crash', () => {
    const { update } = renderTerminalPanel({ isMobile: true, sessions: [{ name: 'claude-1', provider: 'claude', summary: 'Fix the total', isNameMade: true }] })
    update({ sessions: [] })
    expect(screen.getByText('Fix the total')).toBeTruthy()
  })
  it('keeps a slim header with provider icon, session name, and the per-pane mic', () => {
    const { container } = renderTerminalPanel({ isMobile: true })
    expect(screen.getByText('claude-1')).toBeTruthy()
    expect(container.querySelector('img[src="/claude-code-symbol.svg"]')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Start voice recording' })).toBeTruthy()
    // Even on mobile the split/close affordances live in the group tab bar.
    expect(screen.queryByLabelText('Split terminal')).toBeNull()
    expect(screen.queryByLabelText('Close terminal')).toBeNull()
  })
})

describe('terminalPanelDef', () => {
  it('exports an unframed terminal panel definition', () => {
    expect(terminalPanelDef.id).toBe('terminal')
    expect(terminalPanelDef.chrome).toBe('unframed')
    expect(terminalPanelDef.mobileDock).toBe('terminal')
    expect(terminalPanelDef.Component).toBe(TerminalPanel)
    // Unframed panels own their chrome — no framed header hook.
    expect(terminalPanelDef.useHeader).toBeUndefined()
  })
})

describe('TerminalPanel — agent view', () => {
  beforeEach(() => localStorage.setItem('yaco-agent-view', 'chat'))
  afterEach(() => localStorage.clear())

  it.each(['claude', 'codex'])('shows the chat of a %s session and mounts no terminal', async (provider) => {
    renderTerminalPanel({ sessions: [{ name: 'claude-1', provider }] })
    expect(await screen.findByTestId('mock-chat')).toBeTruthy()
    expect(screen.queryByTestId('mock-terminal')).toBeNull()
  })

  it('shows the terminal of a shell session, without a toggle', async () => {
    renderTerminalPanel({ sessions: [{ name: 'claude-1', provider: 'shell' }], isMobile: true })
    await screen.findByTestId('mock-terminal')
    expect(screen.queryByRole('button', { name: /^Show / })).toBeNull()
  })

  it('attaches nothing while the session is not in the list yet', () => {
    renderTerminalPanel({ sessions: [], isMobile: true })
    expect(screen.getByText('Loading session…')).toBeTruthy()
    expect(screen.queryByTestId('mock-terminal')).toBeNull()
  })

  it('keeps the chat of a session that has just ended, until its pane closes', async () => {
    const { update } = renderTerminalPanel()
    const chat = await screen.findByTestId('mock-chat')
    expect(chat.dataset.ended).toBe('false')
    update({ sessions: [] })
    expect(screen.getByTestId('mock-chat')).toBe(chat)
    expect(chat.dataset.ended).toBe('true')
    update({ sessions: [], binding: 'claude-2' })
    expect(screen.queryByTestId('mock-chat')).toBeNull()
    expect(screen.getByText('Loading session…')).toBeTruthy()
  })

  it('the header of a chat has a mic only when voice is available', () => {
    const chatVoice = (available: boolean) => ({ ...DEFAULT_WORKSPACE_VOICE.chat, available })
    renderTerminalPanel({ isMobile: true, chatVoice: chatVoice(false) })
    expect(screen.queryByRole('button', { name: 'Start voice recording' })).toBeNull()
    cleanup()
    renderTerminalPanel({ isMobile: true, chatVoice: chatVoice(true) })
    expect(screen.getByRole('button', { name: 'Start voice recording' })).toBeTruthy()
  })

  it('the mobile header toggle opens the terminal', async () => {
    renderTerminalPanel({ isMobile: true })
    fireEvent.click(screen.getByRole('button', { name: 'Show terminal' }))
    await screen.findByTestId('mock-terminal')
    expect(screen.queryByTestId('mock-chat')).toBeNull()
  })
})

describe('TerminalPanel — the terminal behind the chat', () => {
  const show = (view: 'chat' | 'terminal') => act(() => setAgentView(view))
  const terminal = () => screen.queryByTestId('mock-terminal')
  beforeEach(() => localStorage.setItem('yaco-agent-view', 'terminal'))
  afterEach(() => localStorage.clear())

  it('stays mounted, out of reach, and comes back as the same one', async () => {
    renderTerminalPanel()
    const first = await screen.findByTestId('mock-terminal')
    expect(first.closest('[inert]')).toBeNull()
    show('chat')
    expect(await screen.findByTestId('mock-chat')).toBeTruthy()
    expect(terminal()).toBe(first)
    expect(first.dataset.visible).toBe('false')
    expect(first.closest('[inert]')?.classList.contains('invisible')).toBe(true)
    show('terminal')
    expect(screen.queryByTestId('mock-chat')).toBeNull()
    expect(terminal()).toBe(first)
    expect(first.dataset.visible).toBe('true')
    expect(first.closest('[inert]')).toBeNull()
  })
  it('goes on a phone', async () => {
    const { update } = renderTerminalPanel({ isMobile: true })
    await screen.findByTestId('mock-terminal')
    show('chat')
    expect(terminal()).toBeNull()
    // Also when the window becomes that narrow.
    show('terminal')
    update({ isMobile: false })
    show('chat')
    expect(terminal()).not.toBeNull()
    update({ isMobile: true })
    expect(terminal()).toBeNull()
  })
  it('goes with its session, also when the pane gets that one again', async () => {
    const sessions = ['claude-1', 'claude-2'].map(name => ({ name, provider: 'claude' }))
    const { update } = renderTerminalPanel({ sessions })
    await screen.findByTestId('mock-terminal')
    show('chat')
    update({ binding: 'claude-2' })
    expect(terminal()).toBeNull()
    update({ binding: 'claude-1' })
    expect(terminal()).toBeNull()
  })
  it('a hidden tab mounts no terminal until it is shown', async () => {
    const { update } = renderTerminalPanel({ visible: false })
    expect(terminal()).toBeNull()
    update({ visible: true })
    await screen.findByTestId('mock-terminal')
    update({ visible: false })
    expect(terminal()).not.toBeNull()
  })
  it('that loses its session does not close the pane of the chat', async () => {
    const { closePane } = renderTerminalPanel()
    await screen.findByTestId('mock-terminal')
    show('chat')
    fireEvent.click(screen.getByText('disconnect'))
    expect(closePane).not.toHaveBeenCalled()
    expect(terminal()).toBeNull()
    expect(await screen.findByTestId('mock-chat')).toBeTruthy()
  })
  it('whose disconnect is answered late does not close the chat, and is a new one after it', async () => {
    localStorage.setItem('yaco-session-ids-by-project', JSON.stringify({ demo: { 'claude-1': '1' } }))
    let answer = () => {}
    vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => { answer = () => resolve({ ok: true, status: 200, json: async () => ({ lost: false }) }) })))
    const { closePane } = renderTerminalPanel({ sessions: [{ name: 'claude-1', provider: 'claude', createdAt: '1' }] })
    const first = await screen.findByTestId('mock-terminal')
    fireEvent.click(screen.getByText('disconnect'))
    show('chat')
    await act(async () => answer())
    expect(closePane).not.toHaveBeenCalled()
    show('terminal')
    expect(terminal()).not.toBeNull()
    expect(terminal()).not.toBe(first)
  })
  it('takes no focus while an empty group is the active one', async () => {
    const { update, instanceId } = renderTerminalPanel({
      focusedPane: { kind: 'terminal', instanceId: 'terminal:2' }, activeGroupId: 'group:empty',
    })
    await screen.findByTestId('mock-terminal')
    const takes = () => terminal()!.dataset.takesFocus
    expect(takes()).toBe('false')
    update({ focusedPane: { kind: 'editor', instanceId: 'editor' } })
    expect(takes()).toBe('false')
    update({ focusedPane: { kind: 'terminal', instanceId }, isMobile: true }) // A phone shows no groups.
    expect(takes()).toBe('true')
    update({ focusedPane: { kind: 'terminal', instanceId }, activeGroupId: 'group:1' })
    expect(takes()).toBe('true')
  })
  it('has no focus while another group is the active one', async () => {
    const { update, instanceId } = renderTerminalPanel({ focusedPane: { kind: 'terminal', instanceId: 'terminal:2' }, activeGroupId: 'group:other' })
    await screen.findByTestId('mock-terminal')
    expect(terminal()!.dataset.focused).toBe('false')
    update({ focusedPane: { kind: 'terminal', instanceId }, activeGroupId: 'group:1' })
    expect(terminal()!.dataset.focused).toBe('true')
  })
  it('takes the focus unless another pane has it', async () => {
    const { update, instanceId } = renderTerminalPanel()
    const takes = () => terminal()!.dataset.takesFocus
    await screen.findByTestId('mock-terminal')
    expect(takes()).toBe('false')
    update({ isMobile: true }) // A phone shows one pane.
    expect(takes()).toBe('unless-typing')
    update({ focusedPane: { kind: 'explorer', instanceId: 'explorer' } })
    expect(takes()).toBe('unless-typing')
    update({ focusedPane: { kind: 'terminal', instanceId: 'terminal' } })
    expect(takes()).toBe('false')
    update({ focusedPane: { kind: 'terminal', instanceId } })
    expect(takes()).toBe('true')
    update({ focusedPane: { kind: 'terminal', instanceId, passive: true } })
    expect(takes()).toBe('unless-typing')
    show('chat')
    expect(screen.getByTestId('mock-chat').dataset.passive).toBe('true')
  })
})
