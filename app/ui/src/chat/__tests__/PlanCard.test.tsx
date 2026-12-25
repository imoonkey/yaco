// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSession, ChatPrompt } from '../../types'
import { PromptCard } from '../PromptCard'
import { updateChatSession } from '../sessionStore'
import type { ChatItem } from '../transcript'

const api = vi.hoisted(() => ({ fetchPrompt: vi.fn(), answerPrompt: vi.fn() }))
vi.mock('../../hooks/useApi', () => api)

const session: AgentSession = {
  name: 'plan-1', provider: 'claude', status: 'blocked', blockReason: 'permission', notice: 'ExitPlanMode: # Plan', statusEnteredAt: 't0', project: 'p', summary: '',
}
const prompt = (extra: Partial<ChatPrompt> = {}): ChatPrompt => ({
  id: 'p1', permission: { kind: 'plan', plan: '# Plan', path: '/plans/a.md' }, cwd: '/work', answerable: true, ...extra,
})
const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const buttons = () => screen.getAllByRole('button').map(b => b.textContent?.trim())

const say = (text: string, isPlan?: true) => updateChatSession('plan-1', () => ({
  page: { epoch: 1, logId: 'l', start: 0, end: 9, context: {}, items: [{ key: '1:0', ts: null, kind: 'assistant', text, isPlan } as ChatItem, { key: '2:0', ts: null, kind: 'info', text: 'x' } as ChatItem] },
}))

beforeEach(() => {
  say('# Plan')
  vi.useFakeTimers()
  api.fetchPrompt.mockReset().mockResolvedValue(prompt())
  api.answerPrompt.mockReset().mockResolvedValue(undefined)
})
afterEach(() => { cleanup(); vi.useRealTimers(); localStorage.clear() })

async function mount() {
  const view = render(<PromptCard onSendWords={() => {}} session={session} onOpenAgent={vi.fn()} focused visible />)
  await tick()
  return view
}

it.each([['Approve', 'allow'], ['Refuse', 'deny']])('%s sends the decision, 600 ms after the card appears', async (name, decision) => {
  await mount()
  expect(buttons()).toEqual(['Open Terminal', 'Refuse', 'Approve'])
  expect(button(name).disabled).toBe(true)
  await tick(600)
  fireEvent.click(button(name))
  await tick()
  expect(api.answerPrompt.mock.calls).toEqual([['plan-1', 'p1', { decision }]])
  expect(screen.queryByTestId('chat-plan')).toBeNull()
})

it('the row that lets the edits run is a plain button with its words, before Refuse and Approve', async () => {
  const row = 'Yes, auto-accept edits'
  api.fetchPrompt.mockResolvedValue(prompt({ otherApproval: { row, label: 'Auto-accept edits' } }))
  await mount()
  expect(screen.getAllByRole('button').slice(1).map(b => b.getAttribute('aria-label') ?? b.textContent)).toEqual([row, 'Refuse', 'Approve'])
  expect(button(row).className).toContain('chat-plain-button')
  expect(document.activeElement).toBe(document.body)
  await tick(600)
  fireEvent.click(button(row))
  await tick()
  expect(api.answerPrompt.mock.calls).toEqual([['plan-1', 'p1', { decision: 'allow', row }]])
})

it('the menu of Codex has no field for a text, and its own words', async () => {
  api.fetchPrompt.mockResolvedValue(prompt({ permission: { kind: 'plan', plan: '# Plan' } }))
  await mount()
  await tick(600)
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(buttons()).toEqual(['Open Terminal', 'Stay in Plan mode', 'Implement'])
  fireEvent.click(button('Implement'))
  await tick()
  expect(api.answerPrompt.mock.calls).toEqual([['plan-1', 'p1', { decision: 'allow' }]])
})

it('shows the plan when the chat has another version of it', async () => {
  say('# Old plan', true)
  await mount()
  expect(screen.getByRole('heading').textContent).toBe('Plan')
  expect(screen.getByText('The chat above does not have this version:')).toBeTruthy()
  act(() => say('I write a plan.'))
  expect(screen.getByRole('heading').textContent).toBe('Plan')
  expect(screen.queryByText(/does not have this version/)).toBeNull()
  act(() => say('# Plan'))
  expect(screen.queryByRole('heading')).toBeNull()
})

it('with a text there is only the refusal that has it, and the text outlives a change of view', async () => {
  const view = await mount()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: ' use Postgres ' } })
  view.unmount()
  await mount()
  await tick(600)
  expect(buttons()).toEqual(['Open Terminal', 'Ask for changes'])
  fireEvent.click(button('Ask for changes'))
  await tick()
  expect(api.answerPrompt.mock.calls).toEqual([['plan-1', 'p1', { decision: 'deny', text: 'use Postgres' }]])
})

it('a dialog that Chat cannot check has the reason and only Open Terminal', async () => {
  api.fetchPrompt.mockResolvedValue(prompt({ answerable: false, reason: 'The terminal hides a part.' }))
  await mount()
  expect(screen.getByTestId('chat-plan').textContent).toBe('Approve the plan?The terminal hides a part. Open Terminal')
})
