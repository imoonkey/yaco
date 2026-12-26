// @vitest-environment jsdom
//
// The card of a blocked session over a stubbed API: which answers it sends, and when it
// sends none. The real keys are in the e2e spec.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSession, ChatPrompt } from '../../types'
import { ApiError } from '../../lib/apiError'
import { PromptCard } from '../PromptCard'
import { getChatSession, NO_CHOICE, updateChatSession } from '../sessionStore'

const api = vi.hoisted(() => ({ fetchPrompt: vi.fn(), answerPrompt: vi.fn() }))
vi.mock('../../hooks/useApi', () => api)

const session: AgentSession = {
  name: 'a-1', provider: 'claude', status: 'blocked', blockReason: 'question', notice: 'Which size?', statusEnteredAt: 't0', project: 'p', summary: '',
}
const onOpenAgent = () => {}
const options = ['Small', 'Large'].map(label => ({ label, description: `about ${label}` }))
const prompt = (extra: Partial<ChatPrompt> = {}): ChatPrompt => ({
  id: 'p1', questions: [{ header: 'Size', question: 'Which size?', options, multiSelect: false }], answerable: true, ...extra,
})
const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))
const send = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Send answer' })
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const own = () => screen.getByPlaceholderText('Something else')
const choose = (name: string) => fireEvent.click(screen.getByRole(/^S|^L/.test(name) ? 'radio' : 'checkbox', { name: new RegExp(name) }))

beforeEach(() => {
  vi.useFakeTimers()
  updateChatSession('a-1', () => ({ choices: {} }))
  api.fetchPrompt.mockReset().mockResolvedValue(prompt())
  api.answerPrompt.mockReset().mockResolvedValue(undefined)
})
afterEach(() => { cleanup(); vi.useRealTimers(); localStorage.clear() })

async function mount(visible = true) {
  const utils = render(<PromptCard onSendAfter={null} session={session} onOpenAgent={onOpenAgent} focused visible={visible} />)
  await tick()
  return utils
}

it('sends the chosen option for this prompt, then waits without a card', async () => {
  await mount()
  await tick(600)
  expect(send().disabled).toBe(true)
  choose('Large')
  fireEvent.click(send())
  await tick()
  expect(api.answerPrompt).toHaveBeenCalledWith('a-1', 'p1', { answers: [{ options: [1] }] })
  expect(screen.queryByTestId('chat-question')).toBeNull()
})

it('takes no tap for 600 ms after another prompt appears', async () => {
  await mount()
  await tick(600)
  choose('Large')
  expect(send().disabled).toBe(false)
  api.fetchPrompt.mockResolvedValue(prompt({ id: 'p2' }))
  await tick(1400)
  expect(screen.getByRole<HTMLInputElement>('radio', { name: /Large/ }).checked).toBe(false)
  choose('Large')
  await tick(500)
  fireEvent.click(send())
  expect(api.answerPrompt).not.toHaveBeenCalled()
  await tick(100)
  fireEvent.click(send())
  expect(api.answerPrompt).toHaveBeenCalledWith('a-1', 'p2', { answers: [{ options: [1] }] })
})

it('own words take the place of an option in a single select, and join them in a multi select', async () => {
  api.fetchPrompt.mockResolvedValue(prompt({
    questions: [
      { header: 'Size', question: 'Which size?', options, multiSelect: false },
      { header: 'Extras', question: 'Which extras?', options: [{ label: 'Bag', description: '' }], multiSelect: true },
    ],
  }))
  await mount()
  await tick(600)
  choose('Small')
  fireEvent.change(own(), { target: { value: ' tiny ' } })
  fireEvent.click(button('Next'))
  await tick(400)
  choose('Bag')
  fireEvent.change(own(), { target: { value: 'box' } })
  fireEvent.click(send())
  expect(api.answerPrompt).toHaveBeenCalledWith('a-1', 'p1', { answers: [{ options: [], text: 'tiny' }, { options: [0], text: 'box' }] })
})

it('says why it was not sent, and keeps the choice', async () => {
  api.answerPrompt.mockRejectedValue(new ApiError(409, { error: 'another send is at work' }))
  await mount()
  await tick(600)
  choose('Large')
  fireEvent.click(send())
  await tick()
  expect(screen.getByRole('status').textContent).toBe('Not sent: another send is at work')
  expect(send().disabled).toBe(false)
})

it('an answer that is not confirmed leaves only Open Terminal', async () => {
  api.answerPrompt.mockRejectedValue(new ApiError(500, { error: 'Not confirmed. Check Terminal.', unknown: true }))
  await mount()
  await tick(600)
  choose('Large')
  api.fetchPrompt.mockRejectedValue(new Error('offline')) // No later look is needed.
  fireEvent.click(send())
  await tick(2000)
  expect(screen.getByRole('status').textContent).toBe('Not confirmed. Check Terminal.')
  expect(screen.getAllByRole('button').map(b => b.textContent?.trim())).toEqual(['Open Terminal'])
})

it('a lost response does not claim that nothing was sent', async () => {
  api.answerPrompt.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await mount()
  await tick(600)
  choose('Large')
  fireEvent.click(send())
  await tick()
  expect(screen.getByRole('status').textContent).toBe('Not confirmed: Failed to fetch')
  fireEvent.click(send())
  await tick()
  expect(api.answerPrompt).toHaveBeenCalledTimes(2)
  expect(screen.queryByTestId('chat-question')).toBeNull()
})

it('says nothing when the agent waits for nothing and only its status is late', async () => {
  await mount()
  api.fetchPrompt.mockResolvedValue(null)
  await tick(2000)
  expect(document.body.textContent).toBe('')
})

it('a late answer keeps the choices of the next prompt', async () => {
  let finish = () => {}
  api.answerPrompt.mockReturnValue(new Promise<void>(resolve => { finish = resolve }))
  await mount()
  await tick(600)
  choose('Large')
  fireEvent.click(send())
  api.fetchPrompt.mockResolvedValue(prompt({ id: 'p2' }))
  await tick(1400)
  choose('Small')
  finish()
  await tick()
  expect(screen.getByRole<HTMLInputElement>('radio', { name: /Small/ }).checked).toBe(true)
})

it('says that the agent does not wait long', async () => {
  api.fetchPrompt.mockResolvedValue(prompt({ note: 'The agent goes on without an answer in 40 s.' }))
  await mount()
  expect(screen.getByRole('status').textContent).toBe('The agent goes on without an answer in 40 s.')
})

it('a prompt that is not known shows the notice of the session', async () => {
  api.fetchPrompt.mockResolvedValue({ answerable: false, reason: 'It is not certain which question the terminal shows.' })
  await mount()
  expect(screen.getByRole('alert').textContent).toContain('Which size?It is not certain')
})

it('looks each 2 s, but not while the pane is hidden', async () => {
  const { rerender } = await mount()
  await tick(4000)
  expect(api.fetchPrompt).toHaveBeenCalledTimes(3)
  rerender(<PromptCard onSendAfter={null} session={session} onOpenAgent={onOpenAgent} focused visible={false} />)
  await tick(4000)
  expect(api.fetchPrompt).toHaveBeenCalledTimes(3)
})

describe('several questions', () => {
  const same = { question: 'Which color?', options, multiSelect: false }
  const questions = ['Front', 'Side', 'Back'].map(header => ({ header, ...same }))
  const shown = () => screen.getByRole('group', { name: /Which color/ }).textContent
  const tap = (name: string) => fireEvent.click(screen.getByText(name), { detail: 1 })
  const key = (name: string, fields: object = {}) => fireEvent.keyDown(document.activeElement!, { key: name, ...fields })
  beforeEach(() => { api.fetchPrompt.mockResolvedValue(prompt({ questions })) })

  it('come one at a time: a tap on an option goes on, but nothing sends by itself', async () => {
    await mount()
    await tick(600)
    expect(shown()).toContain('Front')
    expect(screen.getByText('1 of 3')).toBeTruthy()
    tap('Small')
    await tick(200)
    expect(shown()).toContain('Side')
    await tick(400)
    tap('Large')
    await tick(600)
    tap('Small')
    await tick(1000)
    expect(shown()).toContain('Back')
    expect(api.answerPrompt).not.toHaveBeenCalled()
    fireEvent.click(send())
    expect(api.answerPrompt).toHaveBeenCalledWith('a-1', 'p1', { answers: [{ options: [0] }, { options: [1] }, { options: [0] }] })
  })

  it('the second tap of a double tap answers no other question', async () => {
    await mount()
    await tick(600)
    tap('Small')
    await tick(250)
    tap('Large')
    await tick(1000)
    expect(shown()).toContain('Side')
    expect(screen.queryByRole('radio', { checked: true })).toBeNull()
  })

  it('a second tap leaves a checkbox alone that has own words beside it', async () => {
    api.fetchPrompt.mockResolvedValue(prompt({ questions: [questions[0]!, { ...questions[1]!, multiSelect: true }] }))
    updateChatSession('a-1', () => ({ choices: { p1: [NO_CHOICE, { options: [0], other: true, text: 'box' }] } }))
    await mount()
    tap('Small')
    await tick(250)
    tap('Large')
    expect(getChatSession('a-1').choices.p1![1]).toEqual({ options: [0], other: true, text: 'box' })
  })

  it('takes the focus from no other field when it goes on', async () => {
    const field = document.body.appendChild(document.createElement('textarea'))
    await mount()
    tap('Small')
    field.focus()
    await tick(250)
    expect(shown()).toContain('Side')
    expect(document.activeElement).toBe(field)
    field.remove()
  })

  it('Back shows the choice, and the arrows of the keyboard do not go on', async () => {
    await mount()
    choose('Large')
    await tick(1000)
    expect(shown()).toContain('Front')
    fireEvent.click(button('Next'))
    expect(button('Next').disabled).toBe(true)
    fireEvent.click(button('Back'))
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /Large/ }).checked).toBe(true)
  })

  it('opens again at the first one without an answer', async () => {
    const { unmount } = await mount()
    choose('Large')
    unmount()
    await mount()
    expect(shown()).toContain('Side')
  })

  it('takes the digits of the terminal, and Cmd+Enter sends', async () => {
    await mount()
    await tick(600)
    key('1')
    key('2')
    key('3')
    expect(document.activeElement).toBe(own())
    fireEvent.change(own(), { target: { value: '2 of each' } })
    expect(key('2')).toBe(true)
    expect(key('Enter')).toBe(true)
    expect(api.answerPrompt).not.toHaveBeenCalled()
    key('Enter', { metaKey: true })
    expect(api.answerPrompt).toHaveBeenCalledWith('a-1', 'p1', { answers: [{ options: [0] }, { options: [1] }, { options: [], text: '2 of each' }] })
  })

  it('takes a digit from the message field of its chat only while that is empty', async () => {
    const chat = (draft: string) => (
      <div className="chat-view">
        <PromptCard onSendAfter={null} session={session} onOpenAgent={onOpenAgent} visible focused />
        <div className="chat-composer"><textarea aria-label="Message" value={draft} readOnly /></div>
      </div>
    )
    const { rerender } = render(chat('see '))
    await tick()
    screen.getByLabelText('Message').focus()
    expect(key('1')).toBe(true)
    expect(shown()).toContain('Front')
    rerender(chat(''))
    expect(key('1')).toBe(false)
    expect(shown()).toContain('Side')
    expect(key('a')).toBe(true)
    expect(key('1', { keyCode: 229 })).toBe(true)
    expect(shown()).toContain('Side')
    expect(document.activeElement).toBe(screen.getByLabelText('Message'))
  })

  it('takes no key from another field, and none in a pane without the focus', async () => {
    const field = document.body.appendChild(document.createElement('textarea'))
    field.focus()
    const { rerender } = await mount()
    expect(key('1')).toBe(true)
    field.remove()
    rerender(<PromptCard onSendAfter={null} session={session} onOpenAgent={onOpenAgent} visible focused={false} />)
    expect(key('1')).toBe(true)
    expect(shown()).toContain('Front')
  })
})

it('writes the characters that do not show', async () => {
  const hidden = 'a\u202eb\u200b 👩\u200d💻\nnext'
  api.fetchPrompt.mockResolvedValue(prompt({ questions: [{ header: 'H', question: hidden, options: [{ label: hidden, description: hidden }], multiSelect: false }] }))
  await mount()
  expect(screen.getAllByText((_, node) => node?.children.length === 0 && node.textContent === 'a\\u202eb\\u200b 👩\u200d💻\nnext')).toHaveLength(3)
})

it('says so when an own answer is as long as it can be', async () => {
  await mount()
  const own = screen.getByRole('textbox')
  fireEvent.change(own, { target: { value: 'x'.repeat(499) } })
  expect(screen.queryByText(/500 characters/)).toBeNull()
  fireEvent.change(own, { target: { value: 'x'.repeat(500) } })
  expect(screen.getByText(/500 characters/)).toBeTruthy()
})

it('does not repeat the plan, which the chat has', async () => {
  api.fetchPrompt.mockResolvedValue({ id: 'p1', answerable: false, reason: 'Chat cannot check this request. Answer it in Terminal.' })
  render(<PromptCard onSendAfter={null} session={{ ...session, blockReason: 'permission', notice: 'ExitPlanMode: # Plan' }} onOpenAgent={onOpenAgent} focused visible />)
  await tick()
  expect(screen.getByRole('alert').textContent).toBe('Approve the plan?Answer it in Terminal. Open Terminal')
})

it('shows the patch of Codex with its lines, in place of the notice', async () => {
  const patch = '*** Begin Patch\n*** Update File: a.md\n@@\n+hello\n*** End Patch'
  api.fetchPrompt.mockResolvedValue({ id: 'p1', answerable: false, reason: 'Answer it in Terminal.', patch })
  render(<PromptCard onSendAfter={null} session={{ ...session, blockReason: 'permission', notice: 'apply_patch: a.md' }} onOpenAgent={onOpenAgent} focused visible />)
  await tick()
  expect(screen.getByRole('alert').textContent).toBe(`Needs approval${patch}Answer it in Terminal. Open Terminal`)
})

it('a request that only a scroll hides has a button that scrolls down, and the card stays', async () => {
  api.fetchPrompt.mockResolvedValue(prompt({ answerable: false, reason: 'The terminal is scrolled up.', isScrolledUp: true }))
  await mount()
  api.fetchPrompt.mockResolvedValue(prompt())
  fireEvent.click(screen.getByRole('button', { name: 'Scroll terminal down' }))
  await tick()
  expect(api.answerPrompt.mock.calls).toEqual([['a-1', 'p1', { show: true }]])
  expect(screen.queryByRole('button', { name: 'Scroll terminal down' })).toBeNull()
  expect(send()).toBeTruthy()
})

it('another request that Chat cannot check has no such button', async () => {
  api.fetchPrompt.mockResolvedValue(prompt({ answerable: false, reason: 'Finish it there.' }))
  await mount()
  expect(screen.queryByRole('button', { name: 'Scroll terminal down' })).toBeNull()
})
