// @vitest-environment jsdom
//
// The rows of the subagents in a chat, and the transcript that a row opens.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_WORKSPACE_VOICE } from '../../workspace/context'
import type { AgentSession } from '../../types'
import { ChatView } from '../ChatView'
import { updateChatSession } from '../sessionStore'
import type { ChatItem } from '../transcript'

const api = vi.hoisted(() => ({
  fetchChatPage: vi.fn(), fetchMode: vi.fn(async () => undefined), fetchSubagentSteps: vi.fn(), fetchPrompt: vi.fn(), fetchSuggestion: vi.fn(), fetchComposerCatalog: vi.fn(), fetchSessionFiles: vi.fn(),
}))
vi.mock('../../hooks/useApi', () => api)
vi.mock('../../hooks/useSSE', () => ({ readFailed: () => {}, addSSEListener: () => () => {} }))

const item = (offset: number, content: object) => ({ key: `${offset}:0`, ts: new Date(offset * 1000).toISOString(), ...content }) as ChatItem
const start = (offset: number, id: string) => [
  item(offset, { kind: 'subagent', callId: `c-${id}`, name: `job ${id}`, role: 'Explore' }),
  item(offset, { kind: 'subagent_state', agentId: id, callId: `c-${id}`, state: 'running' }),
]
const end = (offset: number, id: string) => item(offset, { kind: 'subagent_state', agentId: id, state: 'done', durationMs: 5000 })

let logs: Record<string, ChatItem[]>
let onScreen: (seen: boolean) => void
const session: AgentSession = { name: 'a-1', provider: 'claude', status: 'processing', statusEnteredAt: 't0', project: 'p', summary: '' }
const view = (visible = true, status: AgentSession['status'] = 'processing') =>
  <ChatView session={{ ...session, status }} isMobile={false} visible={visible} focused={false} voice={DEFAULT_WORKSPACE_VOICE.chat} files={{ open: () => {}, showChanges: () => {} }} onCommand={async () => true} />
const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))
const row = (name: string | RegExp) => screen.getByRole('button', { name })
const agentPolls = () => api.fetchChatPage.mock.calls.filter(call => call[3] !== undefined).length

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const seen = new Set<(seen: boolean) => void>()
  onScreen = value => act(() => { for (const tell of seen) tell(value) })
  vi.stubGlobal('IntersectionObserver', class {
    tell: (seen: boolean) => void
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) { this.tell = isIntersecting => callback([{ isIntersecting }]) }
    observe() { seen.add(this.tell) }
    disconnect() { seen.delete(this.tell) }
  })
  updateChatSession('a-1', () => ({ page: null, place: null, draft: 'my draft' }))
  logs = {
    main: [item(1, { kind: 'user', text: 'go' }), ...start(2, 'one'), ...start(3, 'two')],
    one: [item(1, { kind: 'user', text: 'the task of one' }), ...start(2, 'deep')],
    deep: [item(1, { kind: 'assistant', text: 'the text of deep' })],
  }
  api.fetchChatPage.mockReset().mockImplementation(async (_name: string, cursor: { after: number } | null, _signal: AbortSignal, agent = 'main') => {
    if (!logs[agent]) throw new Error('404')
    const from = cursor?.after ?? 0
    return { live: null, context: {}, logId: agent, start: from, end: 100, items: from === 0 ? logs[agent] : [], ...(agent !== 'main' && { subagent: { name: `log ${agent}`, callId: `c-${agent}` } }) }
  })
  api.fetchSubagentSteps.mockReset().mockResolvedValue({ one: 'Bash make' })
  api.fetchPrompt.mockReset().mockResolvedValue(null)
  api.fetchSuggestion.mockReset().mockResolvedValue(null)
  api.fetchComposerCatalog.mockReset().mockResolvedValue({ skillPrefix: '/', filePrefix: '@', commands: [], skills: [], builtins: [] })
  api.fetchSessionFiles.mockReset().mockResolvedValue([])
})
afterEach(() => { cleanup(); localStorage.clear(); vi.useRealTimers(); vi.unstubAllGlobals() })

it('asks for the last steps only of those that work, and only while the rows are seen', async () => {
  logs.main!.push(end(9, 'two'))
  const { rerender } = render(view())
  await tick()
  await tick(5000)
  expect(api.fetchSubagentSteps).not.toHaveBeenCalled()
  onScreen(true)
  await tick()
  expect(api.fetchSubagentSteps.mock.lastCall!.slice(0, 2)).toEqual(['a-1', ['one']])
  expect(within(row('Subagent job one, working')).getByTestId('chat-subagent-step').textContent).toBe('Bash make')
  expect(row('Subagent job two, done').textContent).toContain('5.0 s')
  await tick(4000)
  expect(api.fetchSubagentSteps).toHaveBeenCalledTimes(3)

  rerender(view(false))
  await tick(10_000)
  expect(api.fetchSubagentSteps).toHaveBeenCalledTimes(3)
  rerender(view())
  onScreen(true)
  await tick()
  expect(api.fetchSubagentSteps).toHaveBeenCalledTimes(4)
  Object.defineProperty(document, 'hidden', { value: true, configurable: true })
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  await tick(10_000)
  delete (document as { hidden?: boolean }).hidden
  expect(api.fetchSubagentSteps).toHaveBeenCalledTimes(4)
})

it('a row opens the transcript, also of a nested one, and Escape goes back one level', async () => {
  render(view())
  await tick()
  expect(agentPolls()).toBe(0)
  fireEvent.click(row('Subagent job one, working'))
  await tick()
  const one = screen.getByRole('region', { name: 'Subagent job one' })
  expect(within(one).getAllByText('the task of one').length).toBeGreaterThan(0)
  expect(screen.getByRole('textbox', { name: 'Message', hidden: true }).closest('[hidden]')).not.toBeNull()

  fireEvent.click(within(one).getByRole('button', { name: 'Subagent job deep, working' }))
  await tick()
  const deep = screen.getByRole('region', { name: 'Subagent job deep' })
  expect(within(deep).getByText('the text of deep')).toBeTruthy()

  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(screen.queryByRole('region', { name: 'Subagent job deep' })).toBeNull()
  expect(screen.getByRole('region', { name: 'Subagent job one' })).toBeTruthy()
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(screen.queryByTestId('chat-subagent-view')).toBeNull()
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value).toBe('my draft')
  const polls = agentPolls()
  await tick(5000)
  expect(agentPolls()).toBe(polls)
})

it.each([
  ['a call in the foreground, whose id only the hooks know', 'one', 'job one', true],
  ['a nested one, of which the session has no row', 'deep', 'log deep', false],
])('a permission request opens %s, and its call still waits', async (_case, agentId, name, hasState) => {
  const call = item(5, { kind: 'tool', callId: 'x', action: 'run', name: 'Bash', summary: 'rm', input: 'rm' })
  logs = { main: [item(1, { kind: 'user', text: 'go' }), start(2, 'one')[0]!], [agentId]: [call] }
  api.fetchPrompt.mockResolvedValue({ id: 'p', permission: { kind: 'command', command: 'rm' }, cwd: '/', agentType: 'Explore', agentId, answerable: true })
  render(view(true, 'blocked'))
  await tick()
  fireEvent.click(row('From a subagent (Explore)'))
  await tick()
  const opened = screen.getByRole('region', { name: `Subagent ${name}` })
  expect(within(opened).queryByRole('img', { name: 'working' }) !== null).toBe(hasState)
  fireEvent.click(within(opened).getByRole('button', { name: /Requested 1 command/ }))
  expect(within(opened).getByText('No result yet')).toBeTruthy()
})

it('says when there is no transcript, and closes with the log of the session', async () => {
  delete logs.one
  render(view())
  await tick()
  fireEvent.click(row('Subagent job one, working'))
  await tick()
  expect(screen.getByText('No transcript found. Trying again…')).toBeTruthy()
  api.fetchChatPage.mockImplementation(async () => ({ live: null, context: {}, logId: 'next', start: 0, end: 5, items: [] }))
  await tick(4000)
  expect(screen.queryByTestId('chat-subagent-view')).toBeNull()
})

it('a transcript has prompts, and not those of the user', async () => {
  render(view())
  await tick()
  fireEvent.click(row(/^Subagent job one/))
  await tick()
  const bar = within(screen.getByTestId('chat-subagent-view'))
  expect(bar.getByRole('button', { name: /^Prompts/ })).toBeTruthy()
  expect(bar.queryByRole('button', { name: /^Your prompts/ })).toBeNull()
})
