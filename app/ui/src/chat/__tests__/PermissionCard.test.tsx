// @vitest-environment jsdom
//
// The card of a permission request over a stubbed API. The real keys are in the e2e spec.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSession, ChatPrompt } from '../../types'
import { ApiError } from '../../lib/apiError'
import { PromptCard } from '../PromptCard'
import { updateChatSession } from '../sessionStore'

const api = vi.hoisted(() => ({ fetchPrompt: vi.fn(), answerPrompt: vi.fn() }))
vi.mock('../../hooks/useApi', () => api)

const session: AgentSession = {
  name: 'a-1', provider: 'claude', status: 'blocked', blockReason: 'permission', notice: 'Bash: ls', statusEnteredAt: 't0', project: 'p', summary: '',
}
const onOpenAgent = vi.fn()
const onSendAfter = vi.fn()
const COMMAND = 'cat > a <<EOF\nrow\nEOF'
const prompt = (extra: Partial<ChatPrompt> = {}): ChatPrompt => ({
  id: 'p1', permission: { kind: 'command', command: COMMAND, description: 'Write a' }, cwd: '/work', answerable: true, ...extra,
})
const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const card = () => screen.getByTestId('chat-permission')
const buttons = () => screen.getAllByRole('button').map(b => b.textContent?.trim())

beforeEach(() => {
  vi.useFakeTimers()
  api.fetchPrompt.mockReset().mockResolvedValue(prompt())
  api.answerPrompt.mockReset().mockResolvedValue(undefined)
})
afterEach(() => { cleanup(); vi.useRealTimers(); localStorage.clear() })

async function mount() {
  render(<PromptCard onSendAfter={onSendAfter} session={session} onOpenAgent={onOpenAgent} focused visible />)
  await tick()
}

it.each([['Allow once', 'allow'], ['Deny', 'deny']])('%s sends the decision for this prompt', async (name, decision) => {
  await mount()
  await tick(600)
  fireEvent.click(button(name))
  await tick()
  expect(api.answerPrompt.mock.calls).toEqual([['a-1', 'p1', { decision }]])
  expect(screen.queryByTestId('chat-permission')).toBeNull()
})

it('has the complete command before the buttons, and no "always"', async () => {
  await mount()
  const text = card().querySelector('pre')!
  expect(text.textContent).toBe(COMMAND)
  expect(card().textContent).toContain('In /work')
  expect(card().textContent).toContain('Write a')
  expect(card().textContent).toContain('Deny stops the current turn')
  expect(text.compareDocumentPosition(button('Allow once'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  expect(buttons()).toEqual(['Open Terminal', 'Deny', 'Allow once'])
  expect(document.activeElement).toBe(document.body)
})

it('takes no tap for 600 ms after a request appears, or can be answered', async () => {
  api.fetchPrompt.mockResolvedValue(prompt({ answerable: false, reason: 'It is not certain' }))
  await mount()
  await tick(1000)
  expect(buttons()).toEqual(['Open Terminal'])
  api.fetchPrompt.mockResolvedValue(prompt())
  await tick(1000)
  expect(button('Allow once').disabled).toBe(true)
  await tick(599)
  fireEvent.click(button('Allow once'))
  expect(api.answerPrompt).not.toHaveBeenCalled()
  await tick(1)
  expect(button('Allow once').disabled).toBe(false)
  api.fetchPrompt.mockResolvedValue(prompt({ id: 'p2' }))
  await tick(1400)
  expect(button('Allow once').disabled).toBe(true)
  expect(button('Deny').disabled).toBe(true)
})

it('a request that Chat cannot check shows all of it and why', async () => {
  api.fetchPrompt.mockResolvedValue(prompt({ answerable: false, reason: 'the terminal hides a part of it' }))
  await mount()
  await tick(600)
  expect(card().querySelector('pre')!.textContent).toBe(COMMAND)
  expect(screen.getByRole('status').textContent).toBe('the terminal hides a part of it')
  expect(buttons()).toEqual(['Open Terminal'])
})

it('a kind that is not known has the notice of the session and why', async () => {
  api.fetchPrompt.mockResolvedValue({ id: 'p1', answerable: false, reason: 'Chat cannot check this request.' })
  await mount()
  expect(screen.getByRole('alert').textContent).toContain('Bash: lsChat cannot check')
})

it('leads to the transcript of the subagent that asks', async () => {
  api.fetchPrompt.mockResolvedValue(prompt({ agentType: 'Explore', agentId: 'a1' }))
  await mount()
  fireEvent.click(button('From a subagent (Explore)'))
  expect(onOpenAgent.mock.calls).toEqual([['a1']])
})

it('names a subagent and gives the warning of the terminal', async () => {
  api.fetchPrompt.mockResolvedValue(prompt({ agentType: 'Explore', note: 'A variable cannot be checked' }))
  await mount()
  expect(card().textContent).toContain('From a subagent (Explore)')
  expect(screen.queryByRole('button', { name: 'From a subagent (Explore)' })).toBeNull()
  expect(card().textContent).toContain('A variable cannot be checked')
  expect(card().textContent).not.toContain('Deny stops')
})

it('says that a command runs in the background, and its time limit', async () => {
  api.fetchPrompt.mockResolvedValue(prompt({ permission: { kind: 'command', command: 'ls', background: true, timeoutMs: 600_000 } }))
  await mount()
  expect(card().textContent).toContain('It runs in the background.')
  expect(card().textContent).toContain('Time limit: 600 s')
})

it.each([
  ['a line between others', 'one\ntwo', 'one\nnew\ntwo', [' one', '+new', ' two']],
  ['all of it', 'one\ntwo', '', ['-one', '-two']],
  ['a first text', '', 'one', ['+one']],
  ['only the end of the last line', 'one', 'one\n', [' one', '+']],
])('shows each line of an edit with its sign: %s', async (_name, before, after, lines) => {
  api.fetchPrompt.mockResolvedValue(prompt({ permission: { kind: 'edit', path: '/work/a.txt', before, after } }))
  await mount()
  expect(card().textContent).toContain('/work/a.txt')
  expect([...card().querySelectorAll('[data-line]')].map(line => line.textContent)).toEqual(lines)
})

it('shows each line of a patch of Codex', async () => {
  const patch = '*** Begin Patch\n*** Update File: a.ts\n@@\n one\n-two\n+*** three\n*** Add File: b.ts\n+hi\n*** End Patch'
  api.fetchPrompt.mockResolvedValue(prompt({ patch, permission: { kind: 'patch', patch, files: ['a.ts', 'b.ts'] } }))
  await mount()
  expect(card().textContent).toContain('Make these edits?')
  expect([...card().querySelectorAll('[data-line]')].map(line => [line.getAttribute('data-line'), line.textContent])).toEqual([
    ['heading', 'Update File: a.ts'], ['hunk', '@@'], ['context', ' one'], ['removed', '-two'], ['added', '+*** three'], ['heading', 'Add File: b.ts'], ['added', '+hi'],
  ])
})

describe('words that are typed while the card is open', () => {
  const type = (draft: string) => act(async () => updateChatSession('a-1', () => ({ draft })))
  beforeEach(() => { updateChatSession('a-1', () => ({ draft: '', images: [] })); onSendAfter.mockReset() })

  it('go out after the denial, and the button says so', async () => {
    await mount()
    await tick(600)
    await type('use python')
    expect(buttons()).toEqual(['Open Terminal', 'Deny and send', 'Allow once'])
    fireEvent.click(button('Deny and send'))
    expect(api.answerPrompt).not.toHaveBeenCalled()
    const first = onSendAfter.mock.calls[0]![0] as () => Promise<boolean>
    await act(async () => { expect(await first()).toBe(true) })
    expect(api.answerPrompt.mock.calls).toEqual([['a-1', 'p1', { decision: 'deny' }]])
  })

  it('do not go out with a denial that failed, or with Allow', async () => {
    api.answerPrompt.mockRejectedValueOnce(new ApiError(409, { error: 'busy' }))
    await mount()
    await tick(600)
    await type('use python')
    fireEvent.click(button('Deny and send'))
    const first = onSendAfter.mock.calls[0]![0] as () => Promise<boolean>
    await act(async () => { expect(await first()).toBe(false) })
    fireEvent.click(button('Allow once'))
    await tick()
    expect(onSendAfter).toHaveBeenCalledTimes(1)
  })

  it.each(['/compact', '!ls'])('a command is not for the agent that asks: %s', async (command) => {
    await mount()
    await type(command)
    expect(buttons()).toEqual(['Open Terminal', 'Deny', 'Allow once'])
  })

  it.each([{ draft: 'for later' }, { images: ['a.png'] }])('a draft from before the card stays, also when the user goes on with it: %j', async (before) => {
    updateChatSession('a-1', () => before)
    await mount()
    await tick(600)
    await type('for later, and more')
    fireEvent.click(button('Deny'))
    await tick()
    expect(api.answerPrompt).toHaveBeenCalledTimes(1)
    expect(onSendAfter).not.toHaveBeenCalled()
  })
})

it('a decision that is not confirmed leaves only Open Terminal', async () => {
  api.answerPrompt.mockRejectedValue(new ApiError(500, { error: 'Not confirmed. Check Terminal.', unknown: true }))
  await mount()
  await tick(600)
  fireEvent.click(button('Allow once'))
  await tick(2000)
  expect(screen.getByRole('status').textContent).toBe('Not confirmed. Check Terminal.')
  expect(buttons()).toEqual(['Open Terminal'])
})
