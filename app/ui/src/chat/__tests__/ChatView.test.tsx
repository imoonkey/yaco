// @vitest-environment jsdom
//
// ChatView over a stubbed API: what the user can do in each session status, and the
// life of a sent message. Scroll behaviour needs a layout engine: see the e2e spec.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSession } from '../../types'
import { ApiError } from '../../lib/apiError'
import { ChatView, type ChatViewProps } from '../ChatView'
import { setDraft } from '../drafts'
import type { ChatItem, ChatPage } from '../transcript'

const api = vi.hoisted(() => ({ fetchChatPage: vi.fn(), sendToSession: vi.fn(), interruptSession: vi.fn() }))
vi.mock('../../hooks/useApi', () => api)

const item = (offset: number, content: object) => ({ key: `${offset}:0`, ts: null, ...content }) as ChatItem
const user = (offset: number, text: string) => item(offset, { kind: 'user', text })
let log: { items: ChatItem[]; end: number; logId: string | null }

/** The server's rule, over `log`. */
async function servePage(_name: string, cursor: { after: number } | null): Promise<ChatPage> {
  const after = cursor?.after ?? 0
  return {
    logId: log.logId, start: after, end: log.end,
    items: log.items.filter(i => parseInt(i.key) >= after),
  }
}

const session = (fields: Partial<AgentSession> = {}): AgentSession =>
  ({ name: 'a-1', provider: 'claude', status: 'idle', statusEnteredAt: 't0', project: 'p', summary: '', ...fields })

function mount(fields: Partial<AgentSession> = {}, props: Partial<ChatViewProps> = {}) {
  const view = (f: Partial<AgentSession>, p: Partial<ChatViewProps>) =>
    <ChatView session={session(f)} isMobile={false} visible focused={false} {...p} />
  const utils = render(view(fields, props))
  return { ...utils, update: (f: Partial<AgentSession>, p: Partial<ChatViewProps> = props) => utils.rerender(view(f, p)) }
}

const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))
const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' })
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const type = (text: string) => fireEvent.change(input(), { target: { value: text } })
const enter = (fields: object = {}) => fireEvent.keyDown(input(), { key: 'Enter', ...fields })

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  setDraft('a-1', '')
  log = { items: [user(0, 'hello')], end: 10, logId: 'log' }
  api.fetchChatPage.mockReset().mockImplementation(servePage)
  api.sendToSession.mockReset().mockResolvedValue(undefined)
  api.interruptSession.mockReset().mockResolvedValue(undefined)
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('session status', () => {
  it('a blocked session takes no text and points to the terminal', async () => {
    const { update } = mount()
    await tick()
    type('yes')
    update({ status: 'blocked', blockReason: 'permission', notice: 'Bash: rm -rf build' })
    expect(input().disabled).toBe(true)
    expect(button('Send').disabled).toBe(true)
    fireEvent.click(button('Send'))
    enter()
    expect(api.sendToSession).not.toHaveBeenCalled()
    expect(screen.getByText('Needs approval')).toBeTruthy()
    expect(screen.getByText('Bash: rm -rf build')).toBeTruthy()
    fireEvent.click(button('Open Terminal'))
    expect(localStorage.getItem('yaco-agent-view')).toBe('terminal')
  })
  it.each([['starting', 'Starting…'], ['crashed', 'Crashed (exit 3)']] as const)('%s disables the composer', async (status, text) => {
    mount({ status, exitCode: 3 })
    await tick()
    expect(input().disabled).toBe(true)
    expect(screen.getByRole('status').textContent).toBe(text)
  })
  it('shows Working and Stop while it processes, but not after an interrupt', async () => {
    mount({ status: 'processing' })
    await tick()
    expect(screen.getByRole('status').textContent).toBe('Working…')
    expect(button('Stop')).toBeTruthy()
    log = { ...log, items: [...log.items, item(10, { kind: 'interrupted' })], end: 20 }
    await tick(1000)
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    expect(input().disabled).toBe(false)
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
    update({ status: 'processing', statusEnteredAt: 't1' })
    expect(button('Stop').disabled).toBe(false)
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
  it('is unconfirmed after 15 s of idle, not while the agent works, and can be dismissed', async () => {
    const { update } = mount({ status: 'processing' })
    await tick()
    type('/model')
    fireEvent.click(button('Send'))
    await tick(20_000)
    expect(screen.getByText('Menus open in Terminal')).toBeTruthy()
    update({ status: 'idle' })
    await tick(14_000)
    expect(screen.queryByText(/Not confirmed/)).toBeNull()
    await tick(1000)
    expect(screen.getByText(/Not confirmed/)).toBeTruthy()
    fireEvent.click(button('Dismiss message'))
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
  it('keeps the draft over a remount and appends dictated text without a send', async () => {
    const { unmount } = mount()
    await tick()
    type('look at')
    unmount()
    const { update } = mount({}, { insertText: 'old', insertKey: 1 })
    await tick()
    expect(input().value).toBe('look at')
    update({}, { insertText: 'the parser', insertKey: 2 })
    expect(input().value).toBe('look at\nthe parser')
    expect(api.sendToSession).not.toHaveBeenCalled()
  })
})

describe('polling', () => {
  it('reads each second while busy, each 4 s while idle, and not at all while hidden', async () => {
    const { update } = mount({ status: 'processing' })
    await tick(3000)
    expect(api.fetchChatPage).toHaveBeenCalledTimes(4)
    update({ status: 'idle' })
    api.fetchChatPage.mockClear()
    await tick(8000)
    expect(api.fetchChatPage).toHaveBeenCalledTimes(2)
    update({ status: 'idle' }, { visible: false })
    api.fetchChatPage.mockClear()
    await tick(20_000)
    expect(api.fetchChatPage).not.toHaveBeenCalled()
    update({ status: 'idle' }, { visible: true })
    expect(api.fetchChatPage).toHaveBeenCalledTimes(1)
  })
  it('keeps the items over a failed poll and says that it reconnects', async () => {
    mount()
    await tick()
    api.fetchChatPage.mockRejectedValueOnce(new Error('offline'))
    await tick(4000)
    expect(screen.getByText('hello')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('Reconnecting…')
    await tick(4000)
    expect(screen.getByRole('status').textContent).toBe('')
  })
})
