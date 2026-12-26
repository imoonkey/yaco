// @vitest-environment jsdom
//
// ChatView over a stubbed API: what the user can do in each session status, and the
// life of a sent message. Scroll behaviour needs a layout engine: see the e2e spec.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSession } from '../../types'
import { ApiError } from '../../lib/apiError'
import { NoAnswerError } from '../../lib/write'
import { ChatView, type ChatViewProps } from '../ChatView'
import { DEFAULT_WORKSPACE_VOICE } from '../../workspace/context'
import { dictate } from '../dictation'
import { addToDraft } from '../addToDraft'
import { getChatSession, renameChatSessions, showChatEnd, updateChatSession } from '../sessionStore'
import type { LiveTurn } from '../live'
import { storedPlace, storePlace } from '../storedPlace'
import type { ChatItem, ChatPage } from '../transcript'

const onCommand = vi.fn(async () => true)
const api = vi.hoisted(() => ({ fetchChatPage: vi.fn(), sendToSession: vi.fn(), interruptSession: vi.fn(), fetchSuggestion: vi.fn(), fetchPrompt: vi.fn(), answerPrompt: vi.fn(), takeBack: vi.fn(), fetchMenu: vi.fn(), fetchMode: vi.fn(async () => undefined), closeMenu: vi.fn(), fetchComposerCatalog: vi.fn(), fetchSessionFiles: vi.fn(), uploadImage: vi.fn(), uploadFile: vi.fn(async (file: File) => `/up/${file.name}`), uploadUrl: (name: string) => `/u/${name}`, chatImageUrl: () => '/i' }))
vi.mock('../../hooks/useApi', () => api)

const signals = vi.hoisted(() => new Set<(event: { data: string }) => void>())
vi.mock('../../hooks/useSSE', () => ({
  readFailed: () => {},
  addSSEListener: (event: string, listener: (event: { data: string }) => void) => {
    if (event !== 'chat') throw new Error(`no such event: ${event}`)
    signals.add(listener)
    return () => { signals.delete(listener) }
  },
}))
/** What the server sends when the log of `handle` changes. */
const signal = (handle: string) => { for (const listener of signals) listener({ data: handle }) }

const item = (offset: number, content: object) => ({ key: `${offset}:0`, ts: null, ...content }) as ChatItem
const user = (offset: number, text: string) => item(offset, { kind: 'user', text })
const INFO = { kind: 'info', text: 'A line beside it' }
const TURN_END = { kind: 'turn_end', durationMs: 20_000 }
let live: LiveTurn | null
let log: { items: ChatItem[]; start: number; end: number; logId: string | null }

/** The server's rule, over `log`. */
type Cursor = { after: number } | { before: number } | null
async function servePage(_name: string, cursor: Cursor): Promise<ChatPage & { live: LiveTurn | null }> {
  if (cursor && 'before' in cursor) {
    return { live, context: {}, logId: log.logId, start: 0, end: cursor.before, items: log.items.filter(i => parseInt(i.key) < cursor.before) }
  }
  const after = cursor && cursor.after <= log.end ? cursor.after : log.start
  return {
    live, context: {}, logId: log.logId, start: after, end: log.end,
    items: log.items.filter(i => parseInt(i.key) >= after),
  }
}

const session = (fields: Partial<AgentSession> = {}): AgentSession =>
  ({ name: 'a-1', provider: 'claude', status: 'idle', statusEnteredAt: 't0', project: 'p', summary: '', ...fields })

function mount(fields: Partial<AgentSession> = {}, props: Partial<ChatViewProps> = {}) {
  const view = (f: Partial<AgentSession>, p: Partial<ChatViewProps>) =>
    <ChatView session={session(f)} isMobile={false} visible focused={false} voice={DEFAULT_WORKSPACE_VOICE.chat} files={{ open: () => {}, showChanges: () => {} }} onCommand={onCommand} {...p} />
  const utils = render(view(fields, props))
  return { ...utils, update: (f: Partial<AgentSession>, p: Partial<ChatViewProps> = props) => utils.rerender(view(f, p)) }
}

const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))
const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' })
/** Not the bar above them, which has the text of a prompt too. */
const messages = () => within(screen.getByTestId('chat-scroller'))
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name: accessible => accessible.startsWith(name) && accessible[name.length] !== ',' })
/** The foot row of the composer. The last row of the messages is a status too. */
const footRow = () => screen.getAllByRole('status').at(-1)!.textContent
const type = (text: string) => fireEvent.change(input(), { target: { value: text } })
const enter = (fields: object = {}) => fireEvent.keyDown(input(), { key: 'Enter', ...fields })

let nearStart: (near: boolean) => void

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      nearStart = near => callback([{ isIntersecting: near }])
    }
    observe() {}
    disconnect() {}
  })
  updateChatSession('a-1', () => ({ draft: '', images: [], uploading: 0, imageError: null, sent: [], page: null, place: null, leftAt: null, news: null, stoppedAt: null, stopping: false, held: null, menu: null, choices: {}, unsureAnswer: null }))
  live = null
  log = { items: [user(0, 'hello')], start: 0, end: 10, logId: 'log' }
  api.fetchChatPage.mockReset().mockImplementation(servePage)
  api.sendToSession.mockReset().mockResolvedValue(undefined)
  api.uploadImage.mockReset().mockImplementation(async (file: File) => `srv-${file.name}`)
  api.interruptSession.mockReset().mockResolvedValue({ inputHeld: false })
  api.fetchSuggestion.mockReset().mockResolvedValue(null)
  api.fetchPrompt.mockReset().mockResolvedValue(null)
  api.fetchMenu.mockReset().mockResolvedValue(null)
  api.takeBack.mockReset().mockRejectedValue(new ApiError(409, { error: 'the box holds other text' }))
  api.closeMenu.mockReset().mockResolvedValue(undefined)
  api.fetchComposerCatalog.mockReset().mockResolvedValue({ skillPrefix: '/', filePrefix: '@', commands: [], skills: [], builtins: [] })
  api.fetchSessionFiles.mockReset().mockResolvedValue([])
})
afterEach(() => { vi.resetModules(); localStorage.clear(); cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

it('the mode in the terminal is newer than the one of the first page', async () => {
  api.fetchMode.mockResolvedValue({ text: 'plan mode on', tone: 'plan' } as never)
  api.fetchChatPage.mockResolvedValue({ live: null, items: [], logId: 'l', start: 0, end: 0, context: { mode: { text: 'auto mode on', tone: 'auto' } } })
  mount()
  await tick()
  await tick()
  expect(screen.getByTestId('chat-status-bar').querySelector('[data-part="mode"]')!.textContent).toBe('plan mode on')
  api.fetchMode.mockResolvedValue(undefined as never)
})

it('`/resume` and `/rename x` are work of yaco: they do not go to the agent', async () => {
  mount()
  await tick()
  for (const text of ['/resume', '/rename fix-login']) {
    type(text)
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(input().value).toBe('')
  }
  expect(onCommand.mock.calls).toEqual([[{ kind: 'history' }], [{ kind: 'rename', name: 'fix-login' }]])
  expect(api.sendToSession).not.toHaveBeenCalled()
  onCommand.mockResolvedValueOnce(false)
  type('/rename taken')
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await tick()
  expect(input().value).toBe('/rename taken')
})

it('a send shows its message also when the user has scrolled up', async () => {
  mount()
  await tick()
  const scroller = screen.getByTestId('chat-scroller')
  Object.defineProperty(scroller, 'scrollTop', { value: -500, writable: true })
  fireEvent.scroll(scroller)
  type('next')
  enter()
  expect(screen.getByTestId('chat-sent').textContent).toContain('next')
  expect(scroller.scrollTop).toBe(0)
  await tick()
})

it('typed text and a reply that is written now do not draw the log again', async () => {
  let drawn = 0
  const prompt = Object.defineProperty(user(0, 'hello'), 'folder', { get: () => { drawn++ } })
  log.items = [prompt]
  mount({ status: 'processing' })
  await tick()
  const before = drawn
  expect(before).toBeGreaterThan(0)
  type('a')
  live = { turn: 't', startedAt: '2026-01-01T00:00:00Z', tools: [], text: { id: 'm', startedAt: '2026-01-01T00:00:00Z', text: 'So far', final: false } }
  signal('a-1')
  await tick()
  expect(screen.getByTestId('chat-preview').textContent).toContain('So far')
  expect(input().value).toBe('a')
  expect(drawn).toBe(before)
})

it('a kept place that is at the end now follows what is new', async () => {
  const layout = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(600)
  const { unmount } = mount()
  await tick()
  unmount()
  const { epoch, end } = getChatSession('a-1').page!
  updateChatSession('a-1', () => ({ place: { epoch, frozen: { end, sent: [], preview: null }, openRows: new Set(), key: '0:0', top: 0 } }))
  log = { ...log, items: [...log.items, user(10, 'later')], end: 20 }
  mount() // `scrollTop` is always 0 here.
  await tick()
  expect(messages().getByText('later')).toBeTruthy()
  layout.mockRestore()
})

it('the line above the new rows goes with the next message of the user', async () => {
  updateChatSession('a-1', () => ({ news: { logId: 'log', end: 0, until: 0, before: '0:0' } }))
  mount()
  await tick()
  expect(screen.getByRole('separator', { name: 'New' })).toBeTruthy()
  type('go on')
  enter()
  await tick()
  expect(screen.queryByRole('separator', { name: 'New' })).toBeNull()
})

it('a request for the end reaches an open chat', async () => {
  mount()
  await tick()
  const scroller = screen.getByTestId('chat-scroller')
  Object.defineProperty(scroller, 'scrollTop', { value: -500, writable: true })
  fireEvent.scroll(scroller)
  act(() => showChatEnd('a-1'))
  await tick()
  expect(scroller.scrollTop).toBe(0)
})

describe('session status', () => {
  it('a blocked session takes no text and points to the terminal', async () => {
    const { update } = mount()
    await tick()
    type('yes')
    update({ status: 'blocked', blockReason: 'permission', notice: 'Bash: rm -rf build' })
    expect(button('Send').disabled).toBe(true)
    fireEvent.click(button('Send'))
    enter()
    expect(api.sendToSession).not.toHaveBeenCalled()
    expect(screen.getByText('Needs approval')).toBeTruthy()
    expect(screen.getByText('Bash: rm -rf build')).toBeTruthy()
    fireEvent.click(button('Open Terminal'))
    expect(localStorage.getItem('yaco-agent-view')).toBe('terminal')
  })
  it('a permission that opens while the user types leaves the input as it is', async () => {
    const { update } = mount({ status: 'processing' }, { focused: true })
    await tick()
    expect(document.activeElement).toBe(input())
    type('then run')
    update({ status: 'blocked', blockReason: 'permission' })
    expect(input().disabled).toBe(false)
    expect(document.activeElement).toBe(input())
    type('then run the tests')
    enter()
    expect(input().value).toBe('then run the tests')
    expect(api.sendToSession).not.toHaveBeenCalled()
    update({ status: 'processing' })
    await tick()
    enter()
    expect(api.sendToSession).toHaveBeenCalledWith('a-1', 'then run the tests', [])
    await tick()
  })
  it('a pane that opens on a blocked session does not take the focus', async () => {
    mount({ status: 'blocked', blockReason: 'permission' }, { focused: true })
    await tick()
    expect(document.activeElement).toBe(document.body)
  })
  it('says that an answer is not certain also when its question is gone, until the next message', async () => {
    let fail = (_: unknown) => {}
    api.answerPrompt.mockReset().mockReturnValue(new Promise((_, reject) => { fail = reject }))
    api.fetchPrompt.mockResolvedValue({
      id: 'p1', answerable: true, questions: [{ header: 'Size', question: 'Which size?', options: [{ label: 'Large', description: '' }], multiSelect: false }],
    })
    const { update } = mount({ status: 'blocked', blockReason: 'question' })
    await tick(700)
    fireEvent.click(screen.getByRole('radio', { name: 'Large' }))
    fireEvent.click(button('Send answer'))
    update({ status: 'processing' })
    fail(new ApiError(500, { error: 'Not confirmed. Check Terminal.', unknown: true }))
    await tick()
    const warning = () => screen.queryByText(/not certain that your answer arrived/)
    expect(warning()).toBeTruthy()
    // The next question does not hide it, and one that is still open says it itself.
    update({ status: 'blocked', blockReason: 'question' })
    await tick()
    expect(warning()).toBeNull()
    api.fetchPrompt.mockResolvedValue({ id: 'p2', answerable: true, questions: [{ header: 'Color', question: 'Which color?', options: [], multiSelect: false }] })
    await tick(2000)
    expect(warning()).toBeTruthy()
    update({ status: 'processing' })
    type('go on')
    enter()
    await tick()
    expect(screen.queryByRole('alert')).toBeNull()
  })
  describe('words with a denial', () => {
    const PERMISSION = { id: 'p1', answerable: true, cwd: '/w', permission: { kind: 'command', command: 'ls' } }
    const HELD = { status: 's', logId: null, end: 0 }
    const deny = async (before = () => {}) => {
      let finish = () => {}
      let fail = (_: unknown) => {}
      api.answerPrompt.mockReset().mockReturnValue(new Promise<void>((resolve, reject) => { finish = resolve; fail = reject }))
      api.fetchPrompt.mockResolvedValue(PERMISSION)
      const view = mount({ status: 'blocked', blockReason: 'permission' })
      await tick(700)
      type('use python')
      act(before)
      fireEvent.click(button('Deny and send'))
      return { ...view, finish: async () => { finish(); await tick() }, fail: async () => { fail(new ApiError(409, { error: 'busy' })); await tick() } }
    }

    it('leave the draft at the tap, and go out one time', async () => {
      const { finish, update } = await deny()
      expect(input().value).toBe('')
      expect(screen.getByTestId('chat-sent').textContent).toContain('use python')
      type('user notes')
      update({ status: 'idle' }) // The state can come before the answer to the denial.
      enter()
      await tick()
      expect(api.sendToSession).not.toHaveBeenCalled()
      await finish()
      expect(api.sendToSession.mock.calls).toEqual([['a-1', 'use python', []]])
      expect(input().value).toBe('user notes')
    })

    it('come back when the network was away for longer than a send may take', async () => {
      const { finish } = await deny()
      await tick(71_000)
      await finish()
      expect(api.sendToSession).not.toHaveBeenCalled()
      expect(input().value).toBe('use python')
      expect(screen.getByText('Not sent: The connection was lost.')).toBeTruthy()
    })

    it('are a message in doubt after a reload in between, which locks nothing', async () => {
      await deny()
      type('and more')
      vi.resetModules()
      const { getChatSession: afterReload } = await import('../sessionStore')
      expect(afterReload('a-1')).toMatchObject({ sent: [{ text: 'use python', state: 'unconfirmed' }], draft: 'and more' })
      expect(afterReload('a-1').sent[0]).not.toHaveProperty('waits')
    })

    it('are not taken for sent when the log has the same text before their request', async () => {
      const { finish } = await deny()
      log = { ...log, items: [...log.items, user(10, 'use python')], end: 20 }
      signal('a-1')
      await tick(50)
      api.sendToSession.mockRejectedValue(new TypeError('Failed to fetch'))
      await finish()
      expect(input().value).toBe('use python')
      expect(screen.getByText('Not confirmed: Failed to fetch')).toBeTruthy()
    })

    it('go out one time also when the view was left and opened again', async () => {
      const { finish, unmount } = await deny()
      unmount()
      mount({ status: 'idle' })
      await tick()
      type('another')
      enter()
      await finish()
      expect(api.sendToSession.mock.calls).toEqual([['a-1', 'use python', []]])
    })

    it('come back into the draft when the denial fails', async () => {
      const { fail } = await deny()
      type('and more')
      await fail()
      expect(api.sendToSession).not.toHaveBeenCalled()
      expect(screen.queryByTestId('chat-sent')).toBeNull()
      expect(input().value).toBe('use python\nand more')
    })

    it('come back with an image and the note of a stop when the denial fails', async () => {
      const image = 'a'.repeat(32) + '.png'
      const { fail } = await deny(() => updateChatSession('a-1', () => ({ images: [image], held: HELD })))
      expect(getChatSession('a-1')).toMatchObject({ images: [], held: null })
      await fail()
      expect(getChatSession('a-1')).toMatchObject({ draft: 'use python', images: [image], held: HELD })
    })

    it('come back with the note of the menu when a menu refuses them after the denial', async () => {
      const { finish, update } = await deny()
      api.sendToSession.mockRejectedValue(new ApiError(409, { error: 'the terminal does not show its input box' }))
      api.fetchMenu.mockResolvedValue({ closes: false })
      update({ status: 'processing' })
      await finish()
      expect(input().value).toBe('use python')
      expect(screen.queryByRole('button', { name: 'Close it' })).toBeNull()
      expect(screen.getByRole('alert').textContent).toBe('A menu or panel is open in TerminalYour message was not sent.')
    })

    it('come back into the draft when the terminal refuses them', async () => {
      const { finish, update } = await deny()
      api.sendToSession.mockRejectedValue(new ApiError(409, { error: 'busy' }))
      update({ status: 'idle' })
      await finish()
      expect(input().value).toBe('use python')
      expect(screen.getByText('Not sent: busy')).toBeTruthy()
    })

    it('go to the session under its new name', async () => {
      const { finish, unmount } = await deny()
      const renames = new Map([['a-1', 'b-1']])
      renameChatSessions(renames, renames)
      unmount()
      await finish()
      expect(api.sendToSession.mock.calls).toEqual([['b-1', 'use python', []]])
    })
  })

  it('a crashed session takes no text', async () => {
    mount({ status: 'crashed', exitCode: 3 })
    await tick()
    expect(input().disabled).toBe(true)
    expect(footRow()).toBe('Crashed (exit 3)')
  })
  it('the first message can be typed while the agent starts, and sent after it', async () => {
    const { update } = mount({ status: 'starting' }, { focused: true })
    await tick()
    expect(document.activeElement).toBe(input())
    expect(footRow()).toBe('Starting…')
    fireEvent.change(input(), { target: { value: 'fix it' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    const send = () => screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement
    expect([input().value, send().disabled]).toEqual(['fix it', true])
    update({ status: 'idle' })
    expect([input().value, send().disabled]).toEqual(['fix it', false])
  })
  it('shows Working and Stop while it processes, but not after an interrupt', async () => {
    mount({ status: 'processing' })
    await tick()
    expect(screen.getByTestId('chat-working').textContent).toMatch(/^Working/)
    expect(footRow()).toBe('')
    expect(button('Stop')).toBeTruthy()
    log = { ...log, items: [...log.items, item(10, { kind: 'interrupted' })], end: 20 }
    await tick(1000)
    expect(screen.getByTestId('chat-working').textContent).toBe('')
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    expect(input().disabled).toBe(false)
  })
  it('an interrupt stays the last event when lines beside the conversation follow it', async () => {
    log = { ...log, items: [...log.items, item(10, { kind: 'interrupted' }), item(20, INFO), item(30, TURN_END)], end: 40 }
    mount({ status: 'processing' })
    await tick()
    expect(screen.getByText('A line beside it')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
  })
  it('a failed turn of Codex shows its error and no work, before the status is right', async () => {
    const failed = item(10, { kind: 'notice', text: 'You’ve hit your usage limit.', isError: true })
    log = { ...log, items: [...log.items, failed], end: 20 }
    mount({ status: 'processing' })
    await tick()
    expect(button('Stop')).toBeTruthy() // An error inside a turn: the agent can try again.
    log = { ...log, items: [...log.items, item(20, TURN_END)], end: 30 }
    await tick(1000)
    expect(screen.getByText('You’ve hit your usage limit.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    expect(input().disabled).toBe(false)
  })
  it('a line beside the conversation does not end the lock of Stop', async () => {
    mount({ status: 'processing' })
    await tick()
    fireEvent.click(button('Stop'))
    log = { ...log, items: [...log.items, item(10, INFO)], end: 20 }
    await tick(1000)
    expect(screen.getByText('A line beside it')).toBeTruthy()
    expect(button('Stop').disabled).toBe(true)
  })
  it('Stop sends one Escape until something changes or 3 s pass', async () => {
    const { update } = mount({ status: 'processing' })
    await tick()
    fireEvent.click(button('Stop'))
    fireEvent.click(button('Stop'))
    expect(api.interruptSession).toHaveBeenCalledTimes(1)
    await tick(3000)
    expect(button('Stop').disabled).toBe(false)
    fireEvent.click(button('Stop'))
    expect(button('Stop').disabled).toBe(true)
    await tick()
    update({ status: 'processing', statusEnteredAt: 't1' })
    expect(button('Stop').disabled).toBe(false)
  })
  it('the Stop lock outlives a switch of view', async () => {
    const { unmount } = mount({ status: 'processing' })
    await tick()
    fireEvent.click(button('Stop'))
    unmount()
    mount({ status: 'processing' })
    // Which item is last now is not known before the first read.
    expect(button('Stop').disabled).toBe(true)
    await tick()
    expect(button('Stop').disabled).toBe(true)
    await tick(3000)
    expect(button('Stop').disabled).toBe(false)
  })
  it.each([
    [new ApiError(500, { error: 'no pane' }), 'Could not stop: no pane'],
    [new NoAnswerError(), 'Not confirmed: No answer from the server. It is not certain that this was done.'],
  ])('a failed Stop does not look like a failed message', async (error, text) => {
    api.interruptSession.mockRejectedValue(error)
    mount({ status: 'processing' })
    await tick()
    fireEvent.click(button('Stop'))
    await tick()
    expect(screen.getByRole('alert').textContent).toBe(text)
  })
  it('a menu of the terminal can be closed, or opened there', async () => {
    api.fetchMenu.mockResolvedValue({ closes: true })
    mount()
    await tick()
    type('/usage')
    enter()
    await tick()
    expect(screen.getByTestId('chat-terminal-note').textContent).toMatch(/^A menu or panel is open in Terminal/)
    expect(button('Open Terminal')).toBeTruthy()
    api.fetchMenu.mockResolvedValue(null)
    fireEvent.click(button('Close it'))
    await tick()
    expect(api.closeMenu).toHaveBeenCalledWith('a-1')
    expect(screen.queryByTestId('chat-terminal-note')).toBeNull()
  })
  it('offers no Close when Escape does not surely close the menu, and says that a message was refused', async () => {
    api.sendToSession.mockRejectedValue(new ApiError(409, { error: 'a dialog can be open there' }))
    api.fetchMenu.mockResolvedValue({ closes: false })
    mount()
    await tick()
    type('go on')
    enter()
    await tick()
    expect(screen.getByRole('alert').textContent).toBe('A menu or panel is open in TerminalYour message was not sent.')
    expect(screen.queryByRole('button', { name: 'Close it' })).toBeNull()
    expect(input().value).toBe('go on')
    api.fetchMenu.mockResolvedValue(null)
    await tick(2100)
    expect(screen.queryByTestId('chat-terminal-note')).toBeNull()
  })
  it('looks for a menu after a command and a refusal, not after a message', async () => {
    mount()
    await tick()
    type('go on')
    enter()
    await tick(10_000)
    expect(api.fetchMenu).not.toHaveBeenCalled()
  })
  it('says why a Stop was refused', async () => {
    api.interruptSession.mockRejectedValue(new ApiError(409, { error: 'a dialog can be open there' }))
    const { update } = mount({ status: 'processing' })
    await tick()
    fireEvent.click(button('Stop'))
    await tick()
    expect(screen.getByRole('alert').textContent).toBe('Could not stop: a dialog can be open there')
    update({ status: 'idle' })
    expect(screen.queryByRole('alert')).toBeNull()
    update({ status: 'processing' })
    expect(screen.queryByRole('alert')).toBeNull()
  })
  it('takes the keyboard focus when the input becomes enabled, but not from another control', async () => {
    const { update } = mount({ status: 'crashed' }, { focused: true })
    await tick()
    expect(document.activeElement).toBe(document.body)
    update({ status: 'idle' })
    expect(document.activeElement).toBe(input())
    update({ status: 'blocked' })
    const other = document.body.appendChild(document.createElement('input'))
    other.focus()
    update({ status: 'idle' })
    expect(document.activeElement).toBe(other)
    other.remove()
  })
})

describe('sending', () => {
  it('shows the message until the log has it', async () => {
    mount()
    await tick()
    type('run it')
    enter()
    expect(input().value).toBe('')
    expect(screen.getByTestId('chat-sent').getAttribute('data-state')).toBe('sending')
    await tick()
    expect(screen.getByTestId('chat-sent').getAttribute('data-state')).toBe('pending')
    log = { ...log, items: [...log.items, user(10, 'run it')], end: 20 }
    await tick(1000)
    expect(screen.queryByTestId('chat-sent')).toBeNull()
    expect(screen.getAllByText('run it')).toHaveLength(1)
  })
  it('types one message at a time into the terminal', async () => {
    let arrive = () => {}
    api.sendToSession.mockReturnValueOnce(new Promise<void>((resolve) => { arrive = resolve }))
    mount()
    await tick()
    type('first')
    enter()
    type('second')
    enter()
    expect(button('Send').disabled).toBe(true)
    expect(api.sendToSession).toHaveBeenCalledTimes(1)
    arrive()
    await tick()
    enter()
    expect(api.sendToSession).toHaveBeenLastCalledWith('a-1', 'second', [])
  })
  it.each(['fails', 'arrives'])('holds a message on its way over a change of log, until it %s', async (outcome) => {
    let settle = () => {}
    api.sendToSession.mockReturnValueOnce(new Promise<void>((resolve, reject) => {
      settle = outcome === 'fails' ? () => reject(new Error('no pane')) : resolve
    }))
    mount()
    await tick()
    type('unsaved')
    enter()
    type('next')
    log = { items: [], start: 0, end: 5, logId: 'other' }
    await tick(1000)
    enter()
    expect(button('Send').disabled).toBe(true)
    expect(api.sendToSession).toHaveBeenCalledTimes(1)
    settle()
    await tick()
    expect(input().value).toBe(outcome === 'fails' ? 'unsaved\nnext' : 'next')
    expect(screen.queryByRole('alert')?.textContent).toBe(outcome === 'fails' ? 'Not confirmed: no pane' : undefined)
    expect(screen.queryByTestId('chat-sent')).toBeNull()
    expect(button('Send').disabled).toBe(false)
  })
  it.each([
    ['arrives', 'next', undefined],
    ['is refused with 409', 'continue\nnext', 'Not sent: waits for an answer'],
    ['is refused with 404', 'continue\nnext', 'Not sent: waits for an answer'],
    ['fails after it arrived', 'next', undefined],
  ])('a record with the same text settles nothing until the request %s', async (outcome, text, alert) => {
    let settle = () => {}
    api.sendToSession.mockReturnValueOnce(new Promise<void>((resolve, reject) => {
      settle = outcome === 'arrives' ? resolve
        : () => reject(outcome.startsWith('is refused') ? new ApiError(Number(outcome.slice(-3)), { error: 'waits for an answer' }) : new Error('timeout'))
    }))
    mount()
    await tick()
    type('continue')
    enter()
    type('next')
    log = { ...log, items: [...log.items, user(10, 'continue')], end: 20 }
    await tick(1000)
    expect(messages().getAllByText('continue')).toHaveLength(1)
    enter()
    expect(button('Send').disabled).toBe(true)
    expect(api.sendToSession).toHaveBeenCalledTimes(1)
    settle()
    await tick()
    expect(input().value).toBe(text)
    expect(screen.queryByRole('alert')?.textContent).toBe(alert)
    expect(screen.queryByTestId('chat-sent')).toBeNull()
    expect(button('Send').disabled).toBe(false)
  })
  it('a message that arrived before a restart of the server does not come back', async () => {
    let fail = () => {}
    api.sendToSession.mockReturnValue(new Promise((_, reject) => { fail = () => reject(new NoAnswerError()) }))
    mount()
    await tick()
    type('run it')
    enter()
    await tick()
    log = { ...log, items: [...log.items, user(10, 'run it')], end: 20 } // No read has it yet.
    fail()
    await tick()
    expect(input().value).toBe('')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByTestId('chat-sent')).toBeNull()
  })
  it('keeps waiting for the log over a switch of view', async () => {
    const { unmount } = mount()
    await tick()
    type('run it')
    enter()
    await tick()
    unmount()
    mount()
    await tick()
    expect(screen.getByTestId('chat-sent').textContent).toBe('run it')
  })
  it('counts the 15 s for each message on its own', async () => {
    mount()
    await tick()
    type('one')
    enter()
    await tick(10_000)
    type('two')
    enter()
    await tick(5000)
    expect(screen.getAllByTestId('chat-sent').map(m => m.getAttribute('data-state'))).toEqual(['unconfirmed', 'pending'])
  })
  it('gives the text back with the error, before what was typed since', async () => {
    let fail = (_: Error) => {}
    api.sendToSession.mockReturnValue(new Promise((_, reject) => { fail = reject }))
    mount()
    await tick()
    type('first')
    enter()
    type('second')
    fail(new ApiError(409, { error: 'waits for an answer' }))
    await tick()
    expect(input().value).toBe('first\nsecond')
    expect(screen.getByRole('alert').textContent).toBe('Not sent: waits for an answer')
    expect(screen.queryByTestId('chat-sent')).toBeNull()
  })
  it('a comment that comes while an answer without words is refused is not that answer', async () => {
    let fail = (_: Error) => {}
    api.sendToSession.mockReturnValue(new Promise((_, reject) => { fail = reject }))
    mount()
    await tick()
    type('> Merge PR 12?\nMy answer: ')
    enter()
    act(() => addToDraft('a-1', 'a.ts:3\nWhy?'))
    fail(new ApiError(409, { error: 'waits for an answer' }))
    await tick()
    expect(input().value).toBe('a.ts:3\nWhy?\n\n> Merge PR 12?\nMy answer: ')
  })
  it.each([
    ['run the tests', 'Queued', 'Not confirmed. Check Terminal.'],
    ['/model', 'Queued', 'Sent. See Terminal for the result.'],
  ])('%j is unconfirmed after 15 s of idle, not while the agent works, and can be dismissed', async (text, waiting, given) => {
    const { update } = mount({ status: 'processing' })
    await tick()
    type(text)
    fireEvent.click(button('Send'))
    await tick(20_000)
    expect(screen.getByText(waiting)).toBeTruthy()
    update({ status: 'idle' })
    await tick(14_000)
    expect(screen.queryByText(given)).toBeNull()
    await tick(1000)
    expect(screen.getByText(given)).toBeTruthy()
    fireEvent.click(button('Dismiss message'))
    expect(screen.queryByTestId('chat-sent')).toBeNull()
  })
  it('a message that is not confirmed can be a draft again', async () => {
    mount()
    await tick()
    type('run it')
    enter()
    await tick(16_000)
    type('and more')
    fireEvent.click(button('Edit'))
    expect(input().value).toBe('run it\nand more')
    expect(document.activeElement).toBe(input())
    expect(screen.queryByTestId('chat-sent')).toBeNull()
  })
  it('Enter does not send with Shift, during IME composition, on a phone, or without text', async () => {
    const { update } = mount()
    await tick()
    enter()
    type('ni hao')
    enter({ shiftKey: true })
    enter({ isComposing: true })
    enter({ keyCode: 229 })
    update({}, { isMobile: true })
    enter()
    expect(api.sendToSession).not.toHaveBeenCalled()
  })
  it('keeps the draft over a remount', async () => {
    const { unmount } = mount()
    await tick()
    type('look at')
    unmount()
    mount()
    await tick()
    expect(input().value).toBe('look at')
  })
})

describe('a message that waits its turn', () => {
  const sentText = () => screen.getByTestId('chat-sent').textContent

  it('is Queued while the agent works, and a message to an idle agent is not', async () => {
    const { update } = mount({ status: 'processing' })
    await tick()
    type('then run it')
    enter()
    await tick()
    expect(sentText()).toBe('then run itQueued · Edit')
    await tick(60_000)
    expect(sentText()).toBe('then run itQueued · Edit')
    log = { ...log, items: [...log.items, user(10, 'then run it')], end: 20 }
    await tick(1000)
    expect(screen.queryByTestId('chat-sent')).toBeNull()

    update({ status: 'idle' })
    type('and now this')
    enter()
    await tick()
    update({ status: 'processing', statusEnteredAt: 't1' })
    expect(sentText()).toBe('and now this')
  })

  it('works again after a Stop when the log does not show the new work', async () => {
    log = { ...log, items: [...log.items, item(10, { kind: 'interrupted' })], end: 20 }
    mount({ status: 'processing' })
    await tick()
    expect(screen.queryByText(/^Working/)).toBeNull()
    type('/compact')
    enter()
    await tick()
    expect(screen.getByText(/^Working/)).toBeTruthy()
    type('then run it')
    enter()
    await tick()
    expect(screen.getAllByTestId('chat-sent')[1].textContent).toBe('then run itQueued · Edit')
  })

  it('is there after a reload, and settles on a record older than the newest page', async () => {
    const first = mount({ status: 'processing' })
    await tick()
    type('then run it')
    enter()
    await tick()
    first.unmount()

    vi.resetModules() // A reload: the memory is gone, localStorage stays.
    const reloaded = await import('../ChatView')
    const view = render(<reloaded.ChatView session={session({ status: 'processing' })} isMobile={false} visible focused={false} voice={DEFAULT_WORKSPACE_VOICE.chat} files={{ open: () => {}, showChanges: () => {} }} onCommand={onCommand} />)
    await tick()
    expect(sentText()).toBe('then run itQueued · Edit')
    view.unmount()

    vi.resetModules()
    const later = await import('../ChatView')
    log = { ...log, items: [user(10, 'then run it'), user(500, 'newest')], start: 500, end: 600 }
    render(<later.ChatView session={session()} isMobile={false} visible focused={false} voice={DEFAULT_WORKSPACE_VOICE.chat} files={{ open: () => {}, showChanges: () => {} }} onCommand={onCommand} />)
    await tick()
    expect(screen.queryByTestId('chat-sent')).toBeNull()
    expect(messages().getByText('newest')).toBeTruthy()
    expect(localStorage.getItem('yaco-chat-sent:a-1')).toBeNull()
  })

  it('a send whose record was seen before its answer is settled by a reload', async () => {
    api.sendToSession.mockReturnValue(new Promise(() => {}))
    mount()
    await tick()
    type('run it')
    enter()
    log = { ...log, items: [...log.items, user(10, 'run it')], end: 20 }
    await tick(1000)
    vi.resetModules()
    const { getChatSession } = await import('../sessionStore')
    expect(getChatSession('a-1').sent).toEqual([])
  })

  it('a send that was out at a reload waits for the log', async () => {
    api.sendToSession.mockReturnValue(new Promise(() => {}))
    mount()
    await tick()
    type('run it')
    enter()
    vi.resetModules()
    const { getChatSession } = await import('../sessionStore')
    expect(getChatSession('a-1').sent).toMatchObject([{ text: 'run it', state: 'pending' }])
  })

  it('a Stop that leaves text in the terminal says so and ends Working', async () => {
    api.interruptSession.mockResolvedValue({ inputHeld: true })
    const { update } = mount({ status: 'processing' })
    await tick()
    fireEvent.click(button('Stop'))
    await tick()
    expect(screen.getByRole('alert').textContent).toMatch(/input box in Terminal holds unsent text/)
    expect(button('Open Terminal')).toBeTruthy()
    expect(screen.queryByText(/^Working/)).toBeNull()
    log = { ...log, items: [...log.items, user(10, 'write a poem'), item(12, INFO), item(14, TURN_END)], end: 20 } // Logged after the Stop.
    await tick(4000)
    expect(messages().getByText('write a poem')).toBeTruthy()
    expect(screen.queryByText(/^Working/)).toBeNull()
    update({ status: 'processing', statusEnteredAt: 't1' })
    expect(screen.getByText(/^Working/)).toBeTruthy()
    type('go on')
    enter()
    await tick()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a message that is refused after such a Stop does not show Working again', async () => {
    api.interruptSession.mockResolvedValue({ inputHeld: true })
    api.sendToSession.mockRejectedValue(new ApiError(409, { error: 'the input box holds unsent text' }))
    const prompt = user(10, 'write a poem')
    log = { ...log, items: [prompt], end: 20 }
    mount({ status: 'processing' })
    await tick()
    fireEvent.click(button('Stop'))
    await tick()
    type('go on')
    enter()
    await tick()
    expect(screen.getByRole('alert').textContent).toBe('Not sent: the input box holds unsent text')
    expect(button('Open Terminal')).toBeTruthy()
    expect(screen.queryByText(/^Working/)).toBeNull()
    expect(input().value).toBe('go on')
  })
})

describe('a new session', () => {
  it('says that a dialog is open in the terminal, before the first message', async () => {
    log = { items: [], start: 0, end: 0, logId: 'log' }
    api.fetchMenu.mockResolvedValue({ closes: false })
    mount({ status: 'idle' })
    await tick()
    expect(api.fetchMenu).not.toHaveBeenCalled()
    await tick(1000)
    expect(screen.getByRole('alert').textContent).toBe('A menu or panel is open in Terminal')
    expect(button('Open Terminal')).toBeTruthy()
    api.fetchMenu.mockResolvedValue(null)
    await tick(2000)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([
    ['one with messages', {}, true], ['one that works', { status: 'processing' as const }, false], ['one that nobody sees', {}, false],
  ])('looks at no other session: %s', async (what, fields, hasItems) => {
    if (!hasItems) log = { items: [], start: 0, end: 0, logId: 'log' }
    mount(fields, { visible: what !== 'one that nobody sees' })
    await tick(6000)
    expect(api.fetchMenu).not.toHaveBeenCalled()
  })
})

describe('a message that comes back', () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); api.takeBack.mockResolvedValue(undefined) })

  it('the prompt of a Stop before the first output is a draft again', async () => {
    api.interruptSession.mockResolvedValue({ inputHeld: true })
    log = { ...log, items: [user(10, 'write a poem')], end: 20 }
    mount({ status: 'processing' })
    await tick()
    type('and more')
    fireEvent.click(button('Stop'))
    await tick()
    expect(api.takeBack.mock.calls).toEqual([['a-1', 'write a poem', false]])
    expect(input().value).toBe('write a poem\nand more')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([['the log has', true], ['the log does not show', false]])('a prompt that %s is in a bubble when nobody knows if the terminal gave it back', async (_what, isLogged) => {
    api.interruptSession.mockResolvedValue({ inputHeld: true })
    api.takeBack.mockRejectedValue(new TypeError('Failed to fetch'))
    if (isLogged) log = { ...log, items: [user(10, 'write a poem')], end: 20 }
    mount({ status: 'processing' })
    await tick()
    if (!isLogged) { type('write a poem'); enter(); await tick() }
    if (!isLogged) log = { ...log, items: [user(10, 'write a poem')], end: 20 }
    fireEvent.click(button('Stop'))
    await tick(4000)
    expect(screen.getByTestId('chat-sent').textContent).toBe('write a poemNot confirmed. Check Terminal. · Edit')
    expect(screen.getByRole('alert').textContent).toMatch(/can still be in the input box/)
    fireEvent.click(button('Edit'))
    expect(input().value).toBe('write a poem')
    expect(screen.queryByTestId('chat-sent')).toBeNull()
  })

  it('a prompt stays in the terminal when the answer to the Stop comes minutes later', async () => {
    let stopped = (_: { inputHeld: boolean }) => {}
    api.interruptSession.mockReturnValue(new Promise(resolve => { stopped = resolve }))
    log = { ...log, items: [user(10, 'write a poem')], end: 20 }
    mount({ status: 'processing' })
    await tick()
    fireEvent.click(button('Stop'))
    vi.setSystemTime(Date.now() + 80_000)
    stopped({ inputHeld: true })
    await tick()
    expect(api.takeBack).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toMatch(/holds unsent text/)
  })

  it('a prompt with a picture stays in the terminal, which says so', async () => {
    api.interruptSession.mockResolvedValue({ inputHeld: true })
    log = { ...log, items: [item(10, { kind: 'user', text: 'look', images: 1 })], end: 20 }
    mount({ status: 'processing' })
    await tick()
    fireEvent.click(button('Stop'))
    await tick()
    expect(api.takeBack).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toMatch(/holds unsent text/)
  })

  it('Edit takes all that waits back into the draft', async () => {
    log = { ...log, items: [user(0, 'go'), item(5, { kind: 'assistant', text: 'I work' })] }
    mount({ status: 'processing' })
    await tick()
    for (const text of ['one', 'two']) { type(text); enter(); await tick() }
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(1)
    type('three')
    fireEvent.click(button('Edit'))
    await tick()
    expect(api.takeBack.mock.calls).toEqual([['a-1', 'one\ntwo', true]])
    expect(input().value).toBe('one\ntwo\nthree')
    expect(screen.queryAllByTestId('chat-sent')).toEqual([])
  })

  const editOne = async (own = '') => {
    log = { ...log, items: [user(0, 'go'), item(5, { kind: 'assistant', text: 'I work' })] }
    const { update } = mount({ status: 'processing' })
    await tick()
    type('one')
    enter()
    await tick()
    type(own)
    let settle = { resolve: () => {}, reject: (_: unknown) => {} }
    api.takeBack.mockReturnValue(new Promise<void>((resolve, reject) => { settle = { resolve, reject } }))
    fireEvent.click(button('Edit'))
    return { ...settle, update }
  }

  it('stays as not confirmed when the answer is lost, and is not in the draft too', async () => {
    const { reject } = await editOne()
    expect(input().value).toBe('')
    reject(new TypeError('Failed to fetch'))
    await tick()
    expect(input().value).toBe('')
    expect(screen.getByTestId('chat-sent').textContent).toBe('oneNot confirmed. Check Terminal. · Edit')
    expect(screen.getByRole('alert').textContent).toBe('Not confirmed: Failed to fetch')
    fireEvent.click(button('Edit'))
    expect(input().value).toBe('one')
    expect(api.takeBack).toHaveBeenCalledTimes(1)
  })

  it('a turn that ends meanwhile does not offer it a second time', async () => {
    const { resolve, update } = await editOne()
    update({ status: 'idle' })
    await tick(16_000)
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    resolve()
    await tick()
    expect(input().value).toBe('one')
    expect(screen.queryByTestId('chat-sent')).toBeNull()
  })

  it('stays in its bubble until the draft has it', async () => {
    const { resolve } = await editOne()
    log = { ...log, end: 40, items: [...log.items, item(30, { kind: 'taken_back', text: 'one' })] }
    await tick(3000)
    expect(api.fetchChatPage.mock.calls.length).toBeGreaterThan(1)
    expect(screen.getByTestId('chat-sent').textContent).toContain('one')
    expect(JSON.parse(localStorage.getItem('yaco-chat-sent:a-1')!)).toMatchObject([{ text: 'one', returns: true }])
    resolve()
    await tick()
    expect(input().value).toBe('one')
    expect(localStorage.getItem('yaco-chat-sent:a-1')).toBeNull()
  })

  it('there is no Edit while a file is on its way into the draft', async () => {
    log = { ...log, items: [user(0, 'go'), item(5, { kind: 'assistant', text: 'I work' })] }
    mount({ status: 'processing' })
    await tick()
    type('one')
    enter()
    await tick()
    act(() => updateChatSession('a-1', () => ({ uploading: 1 })))
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
  })

  it('stays when the agent has it already, and the draft is the one of the user', async () => {
    const { reject } = await editOne('\nmine')
    enter()
    act(() => addToDraft('a-1', '> a comment'))
    reject(new ApiError(409, { error: 'the agent has the message already' }))
    await tick()
    expect(screen.getByRole('alert').textContent).toBe('Cannot edit it: the agent has the message already')
    expect(screen.getAllByTestId('chat-sent')).toHaveLength(1)
    expect(input().value).toBe('\nmine\n\n> a comment')
    expect(api.sendToSession).toHaveBeenCalledTimes(1)
  })

  it('comes above what the user types meanwhile, with the caret in its words', async () => {
    const { resolve } = await editOne('mine')
    input().focus()
    act(() => { type('mine too'); input().setSelectionRange(4, 4); fireEvent.select(input()) })
    resolve()
    await tick()
    expect(input().value).toBe('one\nmine too')
    expect(input().selectionStart).toBe(8)
  })
})

it('a message that is on its way during a rename does not block the chat of the new name', async () => {
  const [from, to] = ['r-1', 'r-2']
  let fail = (_: Error) => {}
  api.sendToSession.mockReturnValue(new Promise((_, reject) => { fail = reject }))
  const { unmount } = mount({ name: from })
  await tick()
  type('go')
  enter()
  const renames = new Map([[from, to]])
  renameChatSessions(renames, renames)
  unmount()
  mount({ name: to })
  await tick()
  expect(getChatSession(to).sent).toMatchObject([{ text: 'go', state: 'sending' }])
  fail(new ApiError(409, { error: 'busy' }))
  await tick()
  expect(input().value).toBe('go')
  expect(getChatSession(to).sent).toEqual([])
  expect(getChatSession(from)).toMatchObject({ draft: '', sent: [] })
})

it('has no note about returned text when the agent answered before the Stop did', async () => {
  let answer = (_: object) => {}
  api.interruptSession.mockReturnValue(new Promise((resolve) => { answer = resolve }))
  mount({ status: 'processing' })
  await tick()
  fireEvent.click(button('Stop'))
  log = { ...log, items: [...log.items, user(10, 'go'), item(20, { kind: 'assistant', text: 'done' })], end: 30 }
  await tick(1000)
  answer({ inputHeld: true })
  await tick()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('the note about returned text ends when the agent answers again, also without a send from here', async () => {
  api.interruptSession.mockResolvedValue({ inputHeld: true })
  log = { items: [user(0, 'hello'), item(5, { kind: 'assistant', text: 'an old answer' })], start: 0, end: 10, logId: 'log' }
  const { unmount } = mount({ status: 'processing' })
  await tick()
  fireEvent.click(button('Stop'))
  await tick()
  log = { ...log, items: [...log.items, item(10, { kind: 'assistant', text: 'half' }), item(12, { kind: 'interrupted' })], end: 20 }
  await tick(1000)
  expect(screen.getByRole('alert')).toBeTruthy()
  unmount()
  log = { ...log, items: [...log.items, user(20, 'sent there'), item(25, { kind: 'assistant', text: 'done' })], end: 30 }
  mount()
  await tick()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('the note ends also when the newest page starts after the message that was answered', async () => {
  updateChatSession('a-1', () => ({ held: { status: 't0', logId: 'log', end: 10 } }))
  log = {
    items: [user(0, 'hello'), user(10, 'sent there'), item(500, { kind: 'assistant', text: 'done' })],
    start: 500, end: 600, logId: 'log',
  }
  mount()
  await tick()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('a joined record that is read before the answer to the last send settles both', async () => {
  mount({ status: 'processing' })
  await tick()
  type('one')
  enter()
  await tick()
  let arrive = () => {}
  api.sendToSession.mockReturnValue(new Promise<void>((resolve) => { arrive = resolve }))
  type('two')
  enter()
  log = { ...log, items: [...log.items, user(10, 'one\ntwo')], end: 20 }
  await tick(1000)
  expect(screen.getAllByTestId('chat-sent')).toHaveLength(2)
  arrive()
  await tick()
  expect(screen.queryByTestId('chat-sent')).toBeNull()
})

it('a joined record settles both also when the answer to the last send is lost', async () => {
  mount({ status: 'processing' })
  await tick()
  type('one')
  enter()
  await tick()
  let lose = (_: Error) => {}
  api.sendToSession.mockReturnValue(new Promise((_, reject) => { lose = reject }))
  type('two')
  enter()
  log = { ...log, items: [...log.items, user(10, 'one\ntwo')], end: 20 }
  await tick(1000)
  lose(new Error('connection lost'))
  await tick()
  expect(screen.queryByTestId('chat-sent')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(input().value).toBe('')
})

it('a joined record settles both also when the chat closed long after it, and then the answer to the last send is lost', async () => {
  const { unmount } = mount({ status: 'processing' })
  await tick()
  type('one')
  enter()
  await tick()
  let lose = (_: Error) => {}
  api.sendToSession.mockReturnValue(new Promise((_, reject) => { lose = reject }))
  type('two')
  enter()
  const since = Array.from({ length: 80 }, (_, n) => item(20 + n * 10, { kind: 'assistant', text: `a${n}` }))
  log = { ...log, items: [...log.items, user(10, 'one\ntwo'), ...since], end: 820 }
  await tick(1000)
  unmount()
  lose(new Error('connection lost'))
  await tick()
  expect(getChatSession('a-1')).toMatchObject({ draft: '', sent: [] })
})

it.each(['log', null])('a lost send gives its text back when the log changed meanwhile, from %s', async (first) => {
  log = { items: [], start: 0, end: 0, logId: first }
  let lose = (_: Error) => {}
  api.sendToSession.mockReturnValue(new Promise((_, reject) => { lose = reject }))
  mount()
  await tick()
  type('one')
  enter()
  if (first === null) {
    log = { items: [], start: 0, end: 5, logId: 'log' } // It adopts this one.
    await tick(1000)
  }
  log = { items: [], start: 0, end: 5, logId: 'next' }
  await tick(1000)
  lose(new Error('connection lost'))
  await tick()
  expect(input().value).toBe('one')
})

describe('a chat that opens again', () => {
  /** The next reads hang until the returned function is called. */
  const holdReads = () => {
    let release = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    api.fetchChatPage.mockImplementation(async (name: string, cursor: Cursor) => { await held; return servePage(name, cursor) })
    return async () => { release(); await tick() }
  }
  const visit = async () => {
    const { unmount } = mount()
    await tick()
    unmount()
  }

  it('shows what it read last, takes text and focus, then reads what is newer', async () => {
    await visit()
    log = { ...log, items: [...log.items, user(10, 'newer')], end: 20 }
    const release = holdReads()
    mount({}, { focused: true })
    expect(screen.queryByText('Loading chat…')).toBeNull()
    expect(messages().getByText('hello')).toBeTruthy()
    expect(document.activeElement).toBe(input())
    await release()
    expect(api.fetchChatPage.mock.lastCall![1]).toEqual({ after: 10 })
    expect(messages().getByText('hello')).toBeTruthy()
    expect(messages().getByText('newer')).toBeTruthy()
  })
  it('shows only the new log after a /clear', async () => {
    await visit()
    log = { items: [user(0, 'fresh start')], start: 0, end: 5, logId: 'other' }
    mount()
    await tick()
    expect(screen.queryByText('hello')).toBeNull()
    expect(messages().getByText('fresh start')).toBeTruthy()
  })
  it('keeps the old page on screen until the new log is read, also when an older page is asked for first', async () => {
    log = { items: [user(500, 'hello')], start: 500, end: 510, logId: 'log' }
    await visit()
    log = { items: [user(600, 'fresh start')], start: 600, end: 700, logId: 'other' }
    let release = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    api.fetchChatPage.mockImplementation(async (name: string, cursor: Cursor) => {
      if (!cursor || 'after' in cursor) await held
      return servePage(name, cursor)
    })
    mount()
    act(() => nearStart(true))
    await tick()
    expect(api.fetchChatPage.mock.calls.some(([, cursor]) => cursor && 'before' in cursor)).toBe(true)
    expect(messages().getByText('hello')).toBeTruthy()
    expect(input().disabled).toBe(false)
    act(() => nearStart(false))
    release()
    await tick()
    expect(screen.queryByText('hello')).toBeNull()
    expect(messages().getByText('fresh start')).toBeTruthy()
  })
  it('takes no message from the time that it finds another log until it has read that one', async () => {
    log = { items: [user(500, 'hello')], start: 500, end: 510, logId: 'log' }
    mount()
    await tick()
    type('go on')
    expect(button('Send').disabled).toBe(false)
    log = { items: [user(600, 'fresh start')], start: 600, end: 700, logId: 'other' }
    let release = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    api.fetchChatPage.mockImplementation(async (name: string, cursor: Cursor) => {
      if (!cursor) await held
      return servePage(name, cursor)
    })
    act(() => nearStart(true))
    await tick()
    expect(button('Send').disabled).toBe(true)
    release()
    await tick()
    enter()
    await tick()
    expect(getChatSession('a-1').sent[0]).toMatchObject({ text: 'go on', logId: 'other', after: 700 })
  })
  it.each(['arrives', 'is refused'])('keeps no long history when it closes during a send, which %s later', async (outcome) => {
    log = { items: Array.from({ length: 100 }, (_, n) => user(n * 10, `m${n}`)), start: 0, end: 1000, logId: 'log' }
    let settle = () => {}
    api.sendToSession.mockReturnValueOnce(new Promise<void>((resolve, reject) => {
      settle = outcome === 'arrives' ? resolve : () => reject(new ApiError(409, { error: 'busy' }))
    }))
    const { unmount } = mount()
    await tick()
    type('one')
    enter()
    if (outcome === 'arrives') {
      log = { ...log, items: [...log.items, user(1000, 'one')], end: 1010 }
      await tick(1000)
    }
    unmount()
    expect(getChatSession('a-1').page!.items).toHaveLength(60)
    expect(getChatSession('a-1').sent).toMatchObject([{ text: 'one' }])
    settle()
    await tick()
    expect(getChatSession('a-1')).toMatchObject({ sent: [], draft: outcome === 'arrives' ? '' : 'one' })
  })
  it.each(['mounted', 'shown'])('sends nothing until it has read the log since it was %s: older records settle no new message', async (how) => {
    let release: () => Promise<void>
    const view = mount()
    await tick()
    log = { ...log, items: [...log.items, user(10, 'go on')], end: 20 } // Typed in the terminal.
    if (how === 'mounted') {
      view.unmount()
      release = holdReads()
      mount()
    } else {
      view.update({}, { visible: false })
      release = holdReads()
      view.update({}, { visible: true })
    }
    type('go on')
    enter()
    expect(button('Send').disabled).toBe(true)
    expect(api.sendToSession).not.toHaveBeenCalled()
    expect(input().value).toBe('go on')
    await release()
    enter()
    await tick()
    expect(api.sendToSession).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('chat-sent').textContent).toBe('go on')
    expect(getChatSession('a-1').sent[0]).toMatchObject({ after: 20 })
  })
  it('does not stop, and does not give a message up, before it has read the log', async () => {
    const first = mount({ status: 'processing' })
    await tick()
    type('one')
    enter()
    await tick()
    first.unmount()
    const release = holdReads()
    const { update } = mount({ status: 'processing' })
    fireEvent.click(button('Stop'))
    expect(api.interruptSession).not.toHaveBeenCalled()
    update({ status: 'idle' })
    await tick(20_000)
    expect(screen.getByTestId('chat-sent').getAttribute('data-state')).toBe('pending')
    log = { ...log, items: [...log.items, user(10, 'one')], end: 20 }
    await release()
    expect(screen.queryByTestId('chat-sent')).toBeNull()
  })
})

it('a slow history read holds the 15 s back', async () => {
  updateChatSession('a-1', () => ({ sent: [{ id: 1, text: 'go', state: 'pending', queued: true, logId: 'log', after: 10 }] }))
  log = { items: [user(10, 'go'), user(500, 'newest')], start: 500, end: 600, logId: 'log' }
  let release = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  api.fetchChatPage.mockImplementation(async (name: string, cursor: Cursor) => {
    if (cursor && 'before' in cursor) await held
    return servePage(name, cursor)
  })
  mount()
  await tick(30_000)
  expect(screen.getByTestId('chat-sent').getAttribute('data-state')).toBe('pending')
  release()
  await tick()
  expect(screen.queryByTestId('chat-sent')).toBeNull()
})

it('a Stop and a send wait for each other', async () => {
  let arrive = () => {}
  api.sendToSession.mockReturnValue(new Promise<void>((resolve) => { arrive = resolve }))
  let stopped = (_: { inputHeld: boolean }) => {}
  api.interruptSession.mockReturnValue(new Promise((resolve) => { stopped = resolve }))
  const view = mount({ status: 'processing' })
  await tick()
  type('one')
  enter()
  expect(button('Stop').disabled).toBe(true)
  arrive()
  await tick()
  fireEvent.click(button('Stop'))
  view.unmount() // The Stop is still out after a switch of view.
  mount({ status: 'processing' })
  await tick()
  type('two')
  enter()
  expect(button('Send').disabled).toBe(true)
  expect(api.sendToSession).toHaveBeenCalledTimes(1)
  await tick(4000)
  expect(button('Stop').disabled).toBe(true) // Also after the lock of 3 s: it is still out.
  stopped({ inputHeld: true })
  await tick()
  expect(button('Send').disabled).toBe(false)
  expect(screen.getByRole('alert').textContent).toMatch(/holds unsent text/)
})

describe('an Enter while a Stop is on its way', () => {
  let stopped: { resolve(answer: { inputHeld: boolean }): void; reject(error: Error): void }
  beforeEach(async () => {
    api.interruptSession.mockReturnValue(new Promise((resolve, reject) => { stopped = { resolve, reject } }))
    mount({ status: 'processing' })
    await tick()
    fireEvent.click(button('Stop'))
    type('go on with b')
    enter()
    expect(api.sendToSession).not.toHaveBeenCalled()
  })

  it('sends the message once the agent has stopped', async () => {
    stopped.resolve({ inputHeld: false })
    await tick()
    expect(api.sendToSession.mock.calls).toEqual([['a-1', 'go on with b', []]])
    expect(input().value).toBe('')
  })

  it.each([
    ['the terminal holds other text', () => stopped.resolve({ inputHeld: true })],
    ['the Stop fails', () => stopped.reject(new ApiError(500, { error: 'no pane' }))],
    ['the user writes on', () => { type('go on with b and c'); stopped.resolve({ inputHeld: false }) }],
    ['the answer to the Stop comes minutes later', () => { vi.setSystemTime(Date.now() + 80_000); stopped.resolve({ inputHeld: false }) }],
  ])('sends nothing when %s', async (_, end) => {
    end()
    await tick()
    expect(api.sendToSession).not.toHaveBeenCalled()
    expect(input().value).toContain('go on with b')
  })
})

it('what waited at such a Stop is not Queued any more, also after a reload', async () => {
  api.interruptSession.mockResolvedValue({ inputHeld: true })
  mount({ status: 'processing' })
  await tick()
  for (const text of ['one', 'two']) {
    type(text)
    enter()
    await tick()
  }
  fireEvent.click(button('Stop'))
  await tick()
  const states = () => screen.getAllByTestId('chat-sent').map(m => m.getAttribute('data-state'))
  expect(states()).toEqual(['unconfirmed', 'unconfirmed'])
  expect(screen.queryByText('Queued')).toBeNull()
  vi.resetModules()
  const { getChatSession } = await import('../sessionStore')
  expect(getChatSession('a-1').sent.map(m => m.state)).toEqual(['unconfirmed', 'unconfirmed'])
})

describe('suggested reply', () => {
  const suggestion = () => screen.queryByTestId('chat-suggestion')
  const tab = (fields: object = {}) => fireEvent.keyDown(input(), { key: 'Tab', ...fields })

  it('a tap or Tab puts it in the draft and sends nothing', async () => {
    api.fetchSuggestion.mockResolvedValue('Run the tests.')
    mount({ statusEnteredAt: 'tap' })
    await tick(1000)
    fireEvent.click(suggestion()!)
    expect(input().value).toBe('Run the tests.')
    expect(suggestion()).toBeNull()
    expect(tab()).toBe(true) // Not taken: the browser moves the focus.
    type('')
    expect(tab({ shiftKey: true })).toBe(true)
    expect(input().value).toBe('')
    expect(tab()).toBe(false)
    expect(input().value).toBe('Run the tests.')
    expect(api.sendToSession).not.toHaveBeenCalled()
  })

  it('gives the foot row and Tab to a voice take', async () => {
    api.fetchSuggestion.mockResolvedValue('Run the tests.')
    const { update } = mount({ statusEnteredAt: 'take' })
    await tick(1000)
    expect(suggestion()).toBeTruthy()
    const voice = { ...DEFAULT_WORKSPACE_VOICE.chat, available: true, state: 'recording' as const, session: 'a-1' }
    update({ statusEnteredAt: 'take' }, { voice })
    expect(suggestion()).toBeNull()
    expect(tab()).toBe(true)
    expect(input().value).toBe('')
    update({ statusEnteredAt: 'take' }, {})
    expect(suggestion()).toBeTruthy()
  })

  it('dictated text goes after a reply that was taken', async () => {
    api.fetchSuggestion.mockResolvedValue('Run the tests.')
    mount({ statusEnteredAt: 'caret' })
    await tick(1000)
    fireEvent.select(input()) // The caret is known: at the start of the empty draft.
    fireEvent.click(suggestion()!)
    act(() => dictate('a-1', 'Then commit.'))
    expect(input().value).toBe('Run the tests. Then commit.')
  })

  it('looks three times for each idle period, stops at the first hit, and never while busy or hidden', async () => {
    const { update } = mount({ status: 'processing' })
    await tick(20_000)
    update({ status: 'idle' }, { visible: false })
    await tick(20_000)
    expect(api.fetchSuggestion).not.toHaveBeenCalled()
    update({ status: 'idle' }, { visible: true })
    await tick(1000)
    expect(api.fetchSuggestion).toHaveBeenCalledTimes(1)
    for (const visible of [false, true, false, true]) {
      update({ status: 'idle' }, { visible })
      await tick(60_000)
    }
    expect(api.fetchSuggestion).toHaveBeenCalledTimes(3)

    api.fetchSuggestion.mockResolvedValue('Next.')
    update({ status: 'idle', statusEnteredAt: 't1' }, { visible: true })
    await tick(60_000)
    expect(api.fetchSuggestion).toHaveBeenCalledTimes(4)
    expect(suggestion()!.textContent).toContain('Next.')
    update({ status: 'processing', statusEnteredAt: 't2' }, { visible: true })
    expect(suggestion()).toBeNull()
  })
})

describe('polling', () => {
  it('reads each second while busy, each 4 s while idle, and not at all while hidden', async () => {
    const { update } = mount({ status: 'processing' })
    await tick(3000)
    expect(api.fetchChatPage).toHaveBeenCalledTimes(4)
    update({ status: 'idle' })
    await tick()
    api.fetchChatPage.mockClear()
    await tick(8000)
    expect(api.fetchChatPage).toHaveBeenCalledTimes(2)
    update({ status: 'idle' }, { visible: false })
    api.fetchChatPage.mockClear()
    await tick(20_000)
    expect(api.fetchChatPage).not.toHaveBeenCalled()
    update({ status: 'idle' }, { visible: true })
    await tick()
    expect(api.fetchChatPage).toHaveBeenCalledTimes(1)
  })
  it('reads at once when the server signals its log, then polls as before', async () => {
    mount()
    await tick()
    api.fetchChatPage.mockClear()
    signal('a-2')
    await tick()
    expect(api.fetchChatPage).not.toHaveBeenCalled()
    log = { ...log, items: [...log.items, user(10, 'from the terminal')], end: 20 }
    signal('a-1')
    await tick()
    expect(messages().getByText('from the terminal')).toBeTruthy()
    expect(api.fetchChatPage).toHaveBeenCalledTimes(1)
    await tick(3999)
    expect(api.fetchChatPage).toHaveBeenCalledTimes(1)
    await tick(1)
    expect(api.fetchChatPage).toHaveBeenCalledTimes(2)
  })
  it('signals during a read give one more read after it, never two at a time', async () => {
    mount()
    await tick()
    let answer = () => {}
    api.fetchChatPage.mockClear().mockImplementationOnce(async (name: string, cursor: Cursor) => {
      const page = await servePage(name, cursor)
      await new Promise<void>(resolve => { answer = resolve })
      return page
    })
    signal('a-1')
    await tick()
    log = { ...log, items: [...log.items, user(10, 'just missed')], end: 20 }
    signal('a-1')
    signal('a-1')
    await tick()
    expect(api.fetchChatPage).toHaveBeenCalledTimes(1)
    answer()
    await tick()
    await tick()
    expect(messages().getByText('just missed')).toBeTruthy()
    expect(api.fetchChatPage).toHaveBeenCalledTimes(2)
  })
  it('signals do not shorten the wait after a failed read', async () => {
    mount()
    await tick()
    let fail = () => {}
    api.fetchChatPage.mockClear().mockImplementation(() => new Promise((_, reject) => { fail = () => reject(new Error('500')) }))
    signal('a-1')
    await tick()
    signal('a-1') // During the read that fails.
    fail()
    await tick()
    await tick(2000)
    signal('a-1') // During the wait.
    await tick(1999)
    expect(api.fetchChatPage).toHaveBeenCalledTimes(1)
    await tick(1)
    expect(api.fetchChatPage).toHaveBeenCalledTimes(2)
  })
  it('signals bring new items, but no other try of a history that failed', async () => {
    log = { ...log, items: [user(50, 'recent')], start: 50, end: 60 }
    mount()
    await tick()
    let tries = 0
    api.fetchChatPage.mockImplementation((name: string, cursor: Cursor) => {
      if (!cursor || !('before' in cursor)) return servePage(name, cursor)
      tries++
      return Promise.reject(new Error('500'))
    })
    act(() => nearStart(true))
    await tick()
    for (const n of [1, 2, 3]) {
      log = { ...log, items: [...log.items, user(50 + 10 * n, `new ${n}`)], end: 60 + 10 * n }
      signal('a-1')
      await tick(1000)
      expect(messages().getByText(`new ${n}`)).toBeTruthy()
      expect(footRow()).toBe('Reconnecting…')
    }
    expect(tries).toBe(1)
    await tick(1000)
    signal('a-1')
    await tick()
    expect(tries).toBe(2)
  })
  it('a hidden or closed chat reads nothing on a signal', async () => {
    const { update, unmount } = mount()
    await tick()
    update({}, { visible: false })
    api.fetchChatPage.mockClear()
    signal('a-1')
    await tick()
    expect(api.fetchChatPage).not.toHaveBeenCalled()
    update({}, { visible: true })
    await tick()
    unmount()
    expect(signals.size).toBe(0)
  })
  it('keeps the items over a failed poll and says that it reconnects', async () => {
    mount()
    await tick()
    api.fetchChatPage.mockRejectedValueOnce(new Error('offline'))
    await tick(4000)
    expect(messages().getByText('hello')).toBeTruthy()
    expect(footRow()).toBe('Reconnecting…')
    await tick(4000)
    expect(footRow()).toBe('')
  })
  it('a history that cannot be read does not hold up new messages', async () => {
    log = { ...log, items: [user(50, 'recent')], start: 50, end: 60 }
    mount()
    await tick()
    api.fetchChatPage.mockImplementation((name: string, cursor: Cursor) =>
      (cursor && 'before' in cursor ? Promise.reject(new Error('offline')) : servePage(name, cursor)))
    act(() => nearStart(true))
    log = { ...log, items: [...log.items, user(60, 'newest')], end: 70 }
    await tick(4000)
    expect(messages().getByText('newest')).toBeTruthy()
    api.fetchChatPage.mockImplementation(servePage)
    log = { ...log, items: [user(0, 'oldest'), ...log.items] }
    await tick(4000)
    expect(messages().getByText('oldest')).toBeTruthy()
  })
  it('draws a new log that reuses the offsets of the old one', async () => {
    mount()
    await tick()
    log = { items: [user(0, 'fresh start')], start: 0, end: 5, logId: 'next' }
    await tick(4000)
    expect(screen.queryByText('hello')).toBeNull()
    expect(messages().getByText('fresh start')).toBeTruthy()
  })
  it('an open call stays open when an older page extends its group', async () => {
    const call = (offset: number, id: string) => [
      item(offset, { kind: 'tool', callId: id, action: 'run', name: 'Bash', summary: id, input: `in ${id}` }),
      item(offset + 1, { kind: 'tool_result', callId: id, text: `out ${id}`, isError: false }),
    ]
    log = { items: call(50, 'b'), start: 50, end: 60, logId: 'log' }
    mount()
    await tick()
    fireEvent.click(screen.getByRole('button', { name: /Ran 1 command/ }))
    expect(screen.getByText('out b')).toBeTruthy()
    log = { ...log, items: [...call(0, 'a'), ...log.items] }
    act(() => nearStart(true))
    await tick()
    expect(screen.getByRole('button', { name: /^Ran 2 commands/ })).toBeTruthy()
    expect(screen.getByText('out b')).toBeTruthy()
  })
})

describe('what the agent does now', () => {
  const NOW = Date.parse('2026-12-23T10:00:00.000Z')
  const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString()
  const run = (id: string, detail: string) => ({ id, tool: 'Bash', detail, startedAt: ago(1) })
  const turn = (seconds: number, ...tools: LiveTurn['tools']): LiveTurn => ({ turn: 'A', startedAt: ago(seconds), tools })
  const row = () => screen.getByTestId('chat-working').textContent
  const call = (offset: number, callId: string) => item(offset, { kind: 'tool', callId, action: 'run', name: 'Bash', summary: 's', input: 's' })
  const busy = { status: 'processing', statusEnteredAt: ago(5) } as const
  beforeEach(() => { vi.setSystemTime(NOW) })

  it('is the time of the turn and the newest call, with the count of the others', async () => {
    live = turn(83, run('a', 'npm test'), run('b', 'sleep 8; seq 1 30'))
    mount(busy)
    await tick()
    expect(row()).toBe('Working 1:23· sleep 8; seq 1 30+1')
    await tick(2000)
    expect(row()).toContain('Working 1:25')
  })

  it('goes on from the start of the turn after a permission, also when the turn ends before the status', async () => {
    live = turn(3723)
    const { update } = mount(busy)
    await tick()
    expect(row()).toBe('Working 1:02:03')
    update({ status: 'blocked', blockReason: 'permission', statusEnteredAt: ago(0) })
    await tick()
    expect(screen.queryByText(/^Working/)).toBeNull()
    update({ ...busy, statusEnteredAt: ago(0) })
    await tick()
    expect(row()).toBe('Working 1:02:03')
    live = null
    signal('a-1')
    await tick()
    expect(row()).toBe('Working 1:02:03')
    live = { ...turn(4), turn: 'B' }
    signal('a-1')
    await tick()
    expect(row()).toBe('Working 0:04')
  })

  it('counts from the status when the hooks name no turn', async () => {
    mount(busy)
    await tick()
    expect(row()).toBe('Working 0:05')
  })

  it('changes with no new item in the log, and is gone when the answer has none', async () => {
    mount(busy)
    await tick()
    live = turn(5, run('a', 'npm test'))
    signal('a-1')
    await tick()
    expect(row()).toContain('npm test')
    live = null
    signal('a-1')
    await tick()
    expect(row()).toBe('Working 0:05')
  })

  it('names the tool when the call has no detail', async () => {
    live = turn(5, { ...run('a', ''), tool: 'wait_agent' })
    mount(busy)
    await tick()
    expect(row()).toContain('· wait_agent')
  })

  it('is not changed by a page of older messages', async () => {
    log = { ...log, start: 5, end: 10, items: [user(5, 'hello')] }
    live = turn(5, run('a', 'npm test'))
    mount(busy)
    await tick()
    live = null
    api.fetchChatPage.mockImplementation(async (name: string, cursor: Cursor) => {
      if (cursor && 'before' in cursor) return servePage(name, cursor)
      return new Promise(() => {}) // The read of newer items gives no answer.
    })
    act(() => nearStart(true))
    await tick(100)
    expect(api.fetchChatPage.mock.calls.some(([, cursor]) => cursor && 'before' in cursor)).toBe(true)
    expect(row()).toContain('npm test')
  })

  it('starts empty after a switch, and is no part of what is kept', async () => {
    live = turn(5, run('a', 'npm test'))
    const { unmount } = mount(busy)
    await tick()
    expect(getChatSession('a-1').page).not.toHaveProperty('live')
    unmount()
    api.fetchChatPage.mockReturnValue(new Promise(() => {}))
    mount(busy)
    await tick()
    expect(row()).toBe('Working…')
  })

  it('names no command when the pane comes back on the screen', async () => {
    live = turn(5, run('a', 'npm test'))
    const { update } = mount(busy)
    await tick()
    update(busy, { visible: false })
    api.fetchChatPage.mockReturnValue(new Promise(() => {}))
    update(busy, { visible: true })
    await tick()
    expect(row()).toBe('Working 0:05')
  })

  it('makes the group of the call say that it runs, until the log has its result', async () => {
    log = { ...log, end: 40, items: [user(0, 'hello'), call(10, 'a'), item(20, { kind: 'tool_result', callId: 'a', text: '', isError: false }), call(30, 'b')] }
    live = turn(5, run('b', 'npm test'))
    mount(busy)
    await tick()
    expect(button('Ran 1 command, running 1')).toBeTruthy()
    // The hook that ends it is late, or never comes, as for a call that was declined.
    log = { ...log, end: 50, items: [...log.items, item(40, { kind: 'tool_result', callId: 'b', text: 'no', isError: true })] }
    signal('a-1')
    await tick()
    expect(screen.getByText('Ran 1 command, requested 1 command')).toBeTruthy()
    expect(row()).toBe('Working 0:05')
  })

  it('leaves no running call after an interrupt, which has no hook', async () => {
    log = { ...log, end: 20, items: [user(0, 'hello'), call(10, 'a')] }
    live = turn(5, run('a', 'npm test'))
    mount(busy)
    await tick()
    expect(button('Running 1 command')).toBeTruthy()
    log = { ...log, end: 30, items: [...log.items, item(20, { kind: 'interrupted' }), item(20, INFO)] }
    signal('a-1')
    await tick()
    expect(button('Requested 1 command')).toBeTruthy()
    expect(screen.queryByText(/npm test/)).toBeNull()
  })

  it('does not bring back the command of an interrupted turn with the next message', async () => {
    log = { ...log, end: 30, items: [user(0, 'hello'), call(10, 'a'), { ...item(20, { kind: 'interrupted' }), ts: ago(2) }] }
    live = turn(60, run('a', 'npm test'))
    mount(busy)
    await tick()
    type('/compact')
    enter()
    await tick()
    expect(row()).toBe('Working 0:05')
    live = { ...turn(1, run('b', 'npm run build')), turn: 'B' }
    signal('a-1')
    await tick()
    expect(row()).toBe('Working 0:01· npm run build')
  })

  it('reads back to the start of a call before it says that the call runs', async () => {
    const at = (seconds: number, entry: ChatItem) => ({ ...entry, ts: ago(seconds) })
    const all = [at(60, user(0, 'hello')), at(50, call(10, 'a')), at(49, item(20, { kind: 'tool_result', callId: 'a', text: 'no', isError: true })), at(9, user(30, 'more'))]
    log = { ...log, start: 30, end: 40, items: all }
    live = turn(60, { ...run('a', 'npm test'), startedAt: ago(50) }, { ...run('b', 'sleep 8'), startedAt: ago(8) })
    api.fetchChatPage.mockImplementation(async (name: string, cursor: Cursor) => {
      if (cursor && 'before' in cursor) await new Promise(resolve => { setTimeout(resolve, 500) })
      return servePage(name, cursor)
    })
    mount(busy)
    await tick()
    expect(row()).toBe('Working 1:00· sleep 8')
    await tick(2000)
    expect(api.fetchChatPage.mock.calls.filter(([, cursor]) => cursor && 'before' in cursor)).toHaveLength(1)
    expect(row()).toBe('Working 1:02· sleep 8')
  })
})

describe('images', () => {
  const file = (name: string, size = 4, type = 'image/png') => Object.defineProperty(new File(['x'], name, { type }), 'size', { value: size })
  const thumbs = () => screen.queryAllByRole('img').map(img => img.getAttribute('src'))
  const choose = async (...files: File[]) => {
    fireEvent.change(screen.getByTestId('chat-image-input'), { target: { files } })
    await tick()
  }
  const paste = (files: File[], types: string[]) => fireEvent.paste(input(), { clipboardData: { files, types } })

  it('shows chosen images, removes one, and sends the others with the text', async () => {
    mount()
    await tick()
    await choose(file('a'), file('b'))
    expect(thumbs()).toEqual(['/u/srv-a', '/u/srv-b'])
    fireEvent.click(button('Remove image 1'))
    expect(thumbs()).toEqual(['/u/srv-b'])
    type('look')
    enter()
    expect(api.sendToSession).toHaveBeenCalledWith('a-1', 'look', ['srv-b'])
    await tick()
    expect(getChatSession('a-1').images).toEqual([])
    expect(screen.getByTestId('chat-sent').querySelector('img')!.getAttribute('src')).toBe('/u/srv-b')
    log = { ...log, items: [...log.items, user(10, 'look [Image #3]')], end: 20 }
    await tick(1000)
    expect(screen.queryByTestId('chat-sent')).toBeNull()
  })
  it('sends an image without text, but not while one is on its way', async () => {
    let arrive = (_name: string) => {}
    api.uploadImage.mockReturnValueOnce(new Promise<string>((resolve) => { arrive = resolve }))
    mount()
    await tick()
    await choose(file('a'))
    type('look')
    expect(screen.getByRole('status', { name: 'Uploading image' })).toBeTruthy()
    enter()
    expect(api.sendToSession).not.toHaveBeenCalled()
    arrive('srv-a')
    await tick()
    type('')
    fireEvent.click(button('Send'))
    expect(api.sendToSession).toHaveBeenCalledWith('a-1', '', ['srv-a'])
  })
  it('gives text and images back when the send is refused', async () => {
    api.sendToSession.mockRejectedValueOnce(new ApiError(409, { error: 'busy' }))
    mount()
    await tick()
    await choose(file('a'))
    type('look')
    enter()
    await tick()
    expect(input().value).toBe('look')
    expect(thumbs()).toEqual(['/u/srv-a'])
    expect(screen.getByRole('alert').textContent).toContain('busy')
  })
  it('says why an image is not attached, and keeps the others', async () => {
    api.uploadImage.mockRejectedValueOnce(new ApiError(415, { error: 'not a PNG' }))
    mount()
    await tick()
    await choose(file('bad'), file('b'))
    expect(screen.getByRole('alert').textContent).toContain('not a PNG')
    expect(thumbs()).toEqual(['/u/srv-b'])
    await choose(file('large', 10 * 1024 * 1024 + 1))
    expect(screen.getByRole('alert').textContent).toContain('larger than 10 MB')
    expect(api.uploadImage).toHaveBeenCalledTimes(2)
    await choose(...['1', '2', '3', '4', '5'].map(name => file(name)))
    expect(screen.getByRole('alert').textContent).toContain('at most 5')
    expect(thumbs()).toHaveLength(5)
  })
  it('keeps the order in which images were attached, not that of their uploads', async () => {
    let arrive = (_name: string) => {}
    api.uploadImage.mockReturnValueOnce(new Promise<string>((resolve) => { arrive = resolve }))
    mount()
    await tick()
    await choose(file('large'))
    await choose(file('small'))
    expect(thumbs()).toEqual([])
    arrive('srv-large')
    await tick()
    expect(thumbs()).toEqual(['/u/srv-large', '/u/srv-small'])
    expect(button('Send').disabled).toBe(false)
  })
  it('warns when the browser cannot keep the images over a reload', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
    mount()
    await tick()
    await choose(file('a'), file('large', 10 * 1024 * 1024 + 1))
    expect(thumbs()).toEqual(['/u/srv-a'])
    const warning = () => screen.queryAllByRole('alert').map(alert => alert.textContent).join()
    expect(warning()).toContain('larger than 10 MB')
    expect(warning()).toContain('a reload loses the images')
    type('look')
    expect(warning()).toContain('a reload loses the images')
    enter()
    await tick()
    expect(warning()).toContain('a reload loses the images')
    setItem.mockRestore()
    type('x')
    expect(warning()).toBe('')
    expect(localStorage.getItem('yaco-chat-sent:a-1')).toContain('srv-a')
  })
  it('typing in one tab keeps the images that another tab saved', async () => {
    updateChatSession('a-1', () => ({ draft: 'old' }))
    localStorage.setItem('yaco-chat-images:a-1', '["srv-other"]')
    localStorage.setItem('yaco-chat-sent:a-1', '[{"id":1}]')
    updateChatSession('a-1', () => ({ draft: 'new' }))
    expect(localStorage.getItem('yaco-chat-images:a-1')).toBe('["srv-other"]')
    expect(localStorage.getItem('yaco-chat-sent:a-1')).toBe('[{"id":1}]')
  })
  it('takes a pasted or dropped image, but the text of a cell', async () => {
    mount()
    await tick()
    expect(paste([file('a')], ['Files', 'text/html'])).toBe(false) // The browser pastes nothing too.
    expect(paste([file('cell')], ['text/plain', 'text/html', 'Files'])).toBe(true)
    expect(paste([], ['text/plain'])).toBe(true)
    const dataTransfer = { files: [file('b')], types: ['Files'], dropEffect: '' }
    expect(fireEvent.dragOver(screen.getByTestId('chat-view'), { dataTransfer })).toBe(false)
    fireEvent.drop(screen.getByTestId('chat-view'), { dataTransfer })
    await tick()
    expect(thumbs()).toEqual(['/u/srv-a', '/u/srv-b'])
  })
  it('puts the path of any other file into the draft', async () => {
    mount()
    await tick()
    type('read')
    paste([file('a.pdf', 4, 'application/pdf'), file('b'), file('photo.heic', 4, 'image/heic')], ['Files'])
    expect(button('Send').disabled).toBe(true)
    await tick()
    expect(thumbs()).toEqual(['/u/srv-b'])
    expect(input().value).toBe('read /up/a.pdf /up/photo.heic ')
    input().setSelectionRange(0, 4) // To copy it, while the next one is on its way.
    fireEvent.select(input())
    paste([file('c.txt', 4, 'text/plain')], ['Files'])
    await tick()
    expect(input().value).toBe('read /up/a.pdf /up/photo.heic /up/c.txt ')
    expect(button('Send').disabled).toBe(false)
  })
  it('a dropped folder says so', async () => {
    mount()
    await tick()
    const items = [{ webkitGetAsEntry: () => ({ isDirectory: true }) }]
    fireEvent.drop(screen.getByTestId('chat-view'), { dataTransfer: { files: [file('src', 4, '')], items, types: ['Files'], dropEffect: '' } })
    await tick()
    expect(screen.getByRole('alert').textContent).toBe('Not attached: a folder. Write its path.')
  })
  it('a blocked session takes no image, and a drop does not leave the app', async () => {
    mount({ status: 'blocked' })
    await tick()
    expect(button('Attach images').disabled).toBe(true)
    const dataTransfer = { files: [file('b')], types: ['Files'], dropEffect: '' }
    expect(fireEvent.drop(screen.getByTestId('chat-view'), { dataTransfer })).toBe(false)
    expect(api.uploadImage).not.toHaveBeenCalled()
  })
  it('keeps the images over a reload, and says when it stopped an upload', async () => {
    updateChatSession('a-1', () => ({ images: ['srv-a'], uploading: 1 }))
    vi.resetModules()
    const reloaded = await import('../sessionStore')
    expect(reloaded.getChatSession('a-1')).toMatchObject({ images: ['srv-a'], uploading: 0, imageError: expect.stringContaining('Attach the image again') })
    vi.resetModules()
    expect((await import('../sessionStore')).getChatSession('a-1').imageError).toBeNull()
  })
  it('Up brings back a prompt without the marks of its images', async () => {
    log = { ...log, items: [user(0, 'look [Image #1]'), user(5, '[Image #2]')] }
    mount()
    await tick()
    fireEvent.keyDown(input(), { key: 'ArrowUp' })
    expect(input().value).toBe('look')
  })
})

describe('a question that does not stop the agent', () => {
  const ask = (offset: number, ...questions: { title: string; options: string[] }[]) =>
    item(offset, { kind: 'assistant', text: 'the question', questions })
  const FRUIT = { title: 'Which fruit?', options: ['Apple', 'Banana'] }
  const add = (...items: ChatItem[]) => { log = { ...log, items: [...log.items, ...items], end: log.end + 100 }; signal('a-1') }
  const open = async (...questions: { title: string; options: string[] }[]) => {
    log = { ...log, items: [user(0, 'hello'), ask(5, ...questions)] }
    const view = mount({ status: 'processing', provider: 'codex' })
    await tick()
    return view
  }

  it('a double tap sends the label once; the draft stays, and the logged answer removes the choices', async () => {
    api.sendToSession.mockResolvedValue(undefined)
    await open(FRUIT)
    type('my draft')
    const banana = button('Banana')
    fireEvent.click(banana)
    fireEvent.click(banana)
    expect(api.sendToSession.mock.calls).toEqual([['a-1', 'Banana', []]])
    await tick()
    fireEvent.click(banana) // On its way, but not logged yet.
    expect(api.sendToSession).toHaveBeenCalledTimes(1)
    expect(input().value).toBe('my draft')
    add(user(20, 'Banana'))
    await tick()
    expect(screen.queryByTestId('chat-choices')).toBeNull()
    expect(screen.queryByTestId('chat-sent')).toBeNull()
  })

  it('a refused answer leaves the draft alone and can be tapped again', async () => {
    api.sendToSession.mockRejectedValue(new ApiError(409, { error: 'busy' }))
    await open(FRUIT)
    fireEvent.click(button('Banana'))
    await tick()
    expect(screen.getByRole('alert').textContent).toBe('Not sent: busy')
    expect(input().value).toBe('')
    expect(button('Banana').disabled).toBe(false)
  })

  it.each([
    ['/compact', '> Which\n> fruit?\nAnswer: /compact'],
    [' !rm x', '> Which\n> fruit?\nAnswer:  !rm x'],
    ['file:///tmp/chart%2Epng', '> Which\n> fruit?\nAnswer: file:///tmp/chart%2Epng'],
    ["'/tmp/a.png' ", "> Which\n> fruit?\nAnswer: '/tmp/a.png' "],
    ['out/chart.PNG', '> Which\n> fruit?\nAnswer: out/chart.PNG'],
    ['A\n/tmp/a.png\nB', '> Which\n> fruit?\nAnswer: A\nAnswer: /tmp/a.png\nAnswer: B'],
    [`${'x'.repeat(500)}/tmp/a.png`, `> Which\n> fruit?\nAnswer: ${'x'.repeat(400)}\nAnswer: ${'x'.repeat(100)}/tmp/a.png`],
    ['a\u001b[201~b', 'a\\u001b[201~b'],
  ])('the option %j cannot act as a command or a key', async (option, sent) => {
    api.sendToSession.mockResolvedValue(undefined)
    await open({ title: 'Which\nfruit?', options: [option] })
    fireEvent.click(screen.getByTestId('chat-choices').querySelector('button')!)
    expect(api.sendToSession.mock.calls).toEqual([['a-1', sent, []]])
  })

  it('an answer that possibly arrived says so, until the log settles it', async () => {
    api.sendToSession.mockRejectedValue(new Error('timeout'))
    await open(FRUIT)
    fireEvent.click(button('Banana'))
    await tick()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByTestId('chat-sent').textContent).toContain('Not confirmed')
    expect(button('Banana').disabled).toBe(true)
    add(user(20, 'Banana'))
    await tick()
    expect(screen.queryByTestId('chat-sent')).toBeNull()
  })

  it('takes no answer while the log cannot be read', async () => {
    await open(FRUIT)
    api.fetchChatPage.mockRejectedValue(new Error('offline'))
    signal('a-1')
    await tick()
    expect(button('Banana').disabled).toBe(true)
  })

  it('takes no answer while a dialog is open', async () => {
    const { update } = await open(FRUIT)
    update({ status: 'blocked', blockReason: 'permission' })
    expect(button('Banana').disabled).toBe(true)
  })

  it('free text only: nothing but the composer', async () => {
    await open({ title: 'Name?', options: [] })
    expect(screen.queryByTestId('chat-choices')).toBeNull()
  })

  it('several questions go out as one message, when each has an answer', async () => {
    api.sendToSession.mockResolvedValue(undefined)
    await open(FRUIT, { title: 'Which\ncolour?', options: ['Red'] }, { title: 'Name?', options: [] })
    const sendAll = () => button('Send answers')
    fireEvent.click(screen.getByRole('radio', { name: 'Banana' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Your own answer: Which\ncolour?' }), { target: { value: 'pink' } })
    expect(sendAll().disabled).toBe(true)
    fireEvent.change(screen.getByRole('textbox', { name: 'Your own answer: Name?' }), { target: { value: ' Bo ' } })
    fireEvent.click(sendAll())
    expect(api.sendToSession.mock.calls).toEqual([['a-1', '> Which fruit?\nAnswer: Banana\n\n> Which\n> colour?\nAnswer: pink\n\n> Name?\nAnswer: Bo', []]])
  })
})

describe('a session that stopped', () => {
  it.each([
    [{ status: 'crashed', exitCode: 137 }, 'Crashed (exit 137)'],
    [{ status: 'idle', idleReason: 'limit' }, 'Usage limit'],
  ] as [Partial<AgentSession>, string][])('%j says so and can go on from the chat, one time for each tap', async (fields, text) => {
    let done = () => {}
    const onContinue = vi.fn(() => new Promise<void>((resolve) => { done = resolve }))
    mount(fields, { onContinue })
    await tick()
    expect(footRow()).toContain(text)
    fireEvent.click(button('Continue'))
    expect(button('Continuing…').disabled).toBe(true)
    expect(onContinue).toHaveBeenCalledTimes(1)
    await act(async () => done())
    expect(button('Continue').disabled).toBe(false)
  })
  it('has it also while the log cannot be read', async () => {
    const { update } = mount({}, { onContinue: vi.fn() })
    await tick()
    api.fetchChatPage.mockRejectedValue(new Error('offline'))
    await tick(5000)
    expect(footRow()).toBe('Reconnecting…')
    update({ status: 'crashed', exitCode: 1 })
    expect(button('Continue')).toBeTruthy()
  })
  it('has no such button while it is idle or at work', async () => {
    const { update } = mount({}, { onContinue: vi.fn() })
    await tick()
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull()
    update({ status: 'processing' })
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull()
  })
})

it('a session that has ended asks nothing about a menu that was open, and shows no note of it', async () => {
  const { update } = mount()
  await tick()
  act(() => updateChatSession('a-1', () => ({ menu: { closes: true } })))
  expect(screen.getByTestId('chat-terminal-note')).toBeTruthy()
  update({}, { ended: true })
  api.fetchMenu.mockClear()
  await tick(10_000)
  expect(api.fetchMenu).not.toHaveBeenCalled()
  expect(screen.queryByTestId('chat-terminal-note')).toBeNull()
})

it('says Compacting only while it works, not when it crashed, ended or went on', async () => {
  let compacting = true
  api.fetchChatPage.mockImplementation(async (...args: Parameters<typeof servePage>) => ({ ...await servePage(...args), context: { process: 'p', compacting } }))
  const { update } = mount({ status: 'processing' })
  await tick()
  expect(screen.getByTestId('chat-working').textContent).toMatch(/^Compacting/)
  update({ status: 'crashed', exitCode: 1 })
  expect(screen.queryByText(/Compacting/)).toBeNull()
  update({ status: 'processing' }, { ended: true })
  expect(screen.queryByText(/Compacting/)).toBeNull()
  compacting = false // The state of a continued session is new.
  update({ status: 'processing' })
  signal('a-1')
  await tick(50)
  expect(screen.getByTestId('chat-working').textContent).toMatch(/^Working/)
})

it('a session that has ended keeps its last text, says so, and asks the server nothing more', async () => {
  const { update } = mount({ status: 'blocked', blockReason: 'permission' })
  await tick()
  type('a draft')
  update({ status: 'blocked', blockReason: 'permission' }, { ended: true, onContinue: vi.fn() })
  api.fetchChatPage.mockClear()
  api.fetchPrompt.mockClear()
  api.fetchMode.mockClear()
  act(() => { window.dispatchEvent(new Event('focus')) })
  await tick(10_000)
  expect(messages().getByText('hello')).toBeTruthy()
  expect(footRow()).toBe('EndedContinue')
  expect(input().value).toBe('a draft')
  expect(button('Send').disabled).toBe(true)
  expect(api.fetchChatPage).not.toHaveBeenCalled()
  expect(api.fetchPrompt).not.toHaveBeenCalled()
  expect(api.fetchMode).not.toHaveBeenCalled()
})

describe('the reading place after a reload', () => {
  const items = Array.from({ length: 30 }, (_, n) => item(n * 10, { kind: 'assistant', text: `t${n}` }))
  const place = { epoch: 0, frozen: { end: 250, sent: [], preview: null }, openRows: new Set<string>(), key: '50:0', top: 0 }
  const texts = () => messages().queryAllByText(/^t\d+$/).map(row => row.textContent)
  beforeEach(() => { log = { items, start: 200, end: 300, logId: 'log' } })
  beforeEach(() => { vi.spyOn(Element.prototype, 'scrollTop', 'get').mockReturnValue(-500) }) // There is no layout here.
  afterEach(() => { sessionStorage.clear(); vi.restoreAllMocks() })

  it('a turn whose work is on an older page has its line, because nothing was drawn before', async () => {
    const turn = items.map((each, n) => (n === 10 ? item(100, { kind: 'tool', callId: 'c', action: 'run', name: 'Bash', summary: 'make', input: 'make' })
      : n === 24 ? item(240, { kind: 'turn_end', durationMs: 60_000 }) : each))
    log = { ...log, items: turn }
    storePlace('a-1', 'log', place)
    mount()
    await tick(200)
    expect(texts()).toContain('t5')
    expect(messages().getByText(/^Worked for/)).toBeTruthy()
  })
  it('goes on with the way back when the pane is built again meanwhile', async () => {
    storePlace('a-1', 'log', place)
    api.fetchChatPage.mockImplementation(async (name: string, cursor: Cursor) => (cursor && 'before' in cursor ? new Promise(() => {}) : servePage(name, cursor)))
    mount()
    await tick(200)
    expect(getChatSession('a-1').page).not.toBeNull()
    cleanup()
    api.fetchChatPage.mockImplementation(servePage)
    mount()
    await tick(200)
    expect(texts().at(-1)).toBe('t24')
    expect(button('New messages')).toBeTruthy()
  })
  it('keeps it when the list is built in a pane that has no size', async () => {
    log = { ...log, start: 0 }
    storePlace('a-1', 'log', place)
    vi.spyOn(Element.prototype, 'scrollTop', 'get').mockReturnValue(0)
    mount()
    await tick(200)
    cleanup()
    expect(storedPlace('a-1')).toMatchObject({ key: '50:0', top: 0 })
  })
  it('the time for the way back does not run while nobody sees the chat', async () => {
    storePlace('a-1', 'log', place)
    api.fetchChatPage.mockImplementation(async (name: string, cursor: Cursor) => (cursor && 'before' in cursor ? new Promise(() => {}) : servePage(name, cursor)))
    const { update } = mount()
    await tick(200)
    update({}, { visible: false })
    await tick(5000)
    expect(storedPlace('a-1')?.key).toBe('50:0')
    api.fetchChatPage.mockImplementation(servePage)
    update({}, { visible: true })
    await tick(200)
    expect(texts().at(-1)).toBe('t24')
  })
  it('keeps it while the pane is not shown and has no size', async () => {
    storePlace('a-1', 'log', place)
    mount()
    await tick(200)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(storedPlace('a-1')).toMatchObject({ key: '50:0', top: 0 })
  })
  it('reads back to it, draws no other place before, and holds what came later', async () => {
    storePlace('a-1', 'log', place)
    let answer = () => {}
    api.fetchChatPage.mockImplementation(async (name: string, cursor: Cursor) => {
      if (cursor && 'before' in cursor) await new Promise<void>((resolve) => { answer = resolve })
      return servePage(name, cursor)
    })
    mount()
    await tick(200)
    expect(screen.queryByTestId('chat-scroller')).toBeNull()
    await act(async () => answer())
    await tick(100)
    expect(texts()).toContain('t5')
    expect(texts().at(-1)).toBe('t24')
    expect(button('New messages')).toBeTruthy()
  })
  it('a message that the user sends meanwhile ends the way back', async () => {
    storePlace('a-1', 'log', place)
    api.fetchChatPage.mockImplementation(async (name: string, cursor: Cursor) => (cursor && 'before' in cursor ? new Promise(() => {}) : servePage(name, cursor)))
    mount()
    await tick(200)
    type('go on')
    enter()
    await tick()
    expect(messages().getByText('go on')).toBeTruthy()
    expect(storedPlace('a-1')).toBeNull()
  })
  it('a chat that the page cache drops keeps its place', () => {
    updateChatSession('a-1', () => ({ page: { epoch: 1, logId: 'log', start: 0, end: 300, items, context: {} } }))
    updateChatSession('a-1', () => ({ place }))
    updateChatSession('a-1', () => ({ page: null, place: null }))
    expect(storedPlace('a-1')?.key).toBe('50:0')
  })
  it('opens at the end when that takes too long, or when the user asks for the end', async () => {
    storePlace('a-1', 'log', place)
    api.fetchChatPage.mockImplementation(async (name: string, cursor: Cursor) => (cursor && 'before' in cursor ? new Promise(() => {}) : servePage(name, cursor)))
    mount()
    await tick(200)
    expect(screen.queryByTestId('chat-scroller')).toBeNull()
    await tick(3000)
    expect(texts().at(-1)).toBe('t29')
    expect(storedPlace('a-1')).toBeNull()
    cleanup()
    storePlace('a-1', 'log', place)
    showChatEnd('a-1')
    expect(storedPlace('a-1')).toBeNull()
  })
})

it('while a question is open, typing after a click in the text stays there, also when it is not drawn', async () => {
  log = { items: [user(0, 'hello')], start: 0, end: 10, logId: 'log' }
  const { update } = mount({}, { focused: true })
  await tick()
  const press = () => {
    input().blur()
    fireEvent.pointerDown(messages().getByText('hello'))
    fireEvent.keyDown(document.body, { key: 'a' })
    return document.activeElement === input()
  }
  expect(press()).toBe(true)
  Object.defineProperty(screen.getByTestId('chat-scroller'), 'scrollTop', { value: -500, writable: true }) // What comes now is not drawn.
  fireEvent.scroll(screen.getByTestId('chat-scroller'))
  log = { ...log, end: 20, items: [...log.items, item(10, { kind: 'assistant', text: 'Which?', questions: [{ title: 'Which?', options: ['A', 'B'] }] })] }
  signal('a-1')
  await tick(1000)
  update({}, { focused: true })
  expect(screen.queryByTestId('chat-choices')).toBeNull()
  expect(press()).toBe(false)
})
