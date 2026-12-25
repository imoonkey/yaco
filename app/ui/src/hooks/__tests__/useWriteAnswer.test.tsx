// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const offerCopy = vi.hoisted(() => vi.fn())
vi.mock('../../lib/offerCopy', () => ({ offerCopy }))
import { setAgentView } from '../../chat/agentView'
import { getChatSession, updateChatSession } from '../../chat/sessionStore'
import { catchTyping, onTypingGiven, takeTyping } from '../../lib/earlyTyping'
import { useWriteAnswer } from '../useWriteAnswer'
import type { AttentionItem } from '../useAttention'

const REPLY = '> 合并 PR 12 "now"?\nMy answer: '
const item: AttentionItem = {
  generation: 'g', type: 'session_ask', tier: 'action', group: 'needs-you', subject: { kind: 'session', project: 'p', sessionName: 'lead' },
  title: '', message: '合并 PR 12 "now"?', tsMs: 0, count: 1, interrupt: false, ask: { options: [], otherwise: 'x', reply: REPLY },
}
const openSession = vi.fn()
const closeBell = vi.fn()
const run = async () => {
  const { result } = renderHook(() => useWriteAnswer(false, openSession, closeBell))
  await act(() => result.current(item))
}
const draft = () => getChatSession('lead').draft
const setDraft = (text: string) => updateChatSession('lead', () => ({ draft: text }))
let status = 204

beforeEach(() => {
  status = 204
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('fetch', vi.fn(async () => new Response(status === 204 ? null : JSON.stringify({ error: 'unsent text' }), { status })))
  setAgentView('chat')
  setDraft('')
})
afterEach(() => { cleanup(); takeTyping('lead', () => {}); vi.unstubAllGlobals(); vi.clearAllMocks() })

it('Chat: puts the quote in an empty composer, one time, and sends nothing', async () => {
  await run()
  expect(draft()).toBe(REPLY)
  expect(openSession).toHaveBeenCalledWith('p', 'lead')
  expect(closeBell).toHaveBeenCalled()
  setDraft(`${REPLY}好, but tomorrow`)
  await run()
  expect(draft()).toBe(`${REPLY}好, but tomorrow`)
  expect(offerCopy).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
})

it('Chat: leaves another draft, or an image, and offers the quote to copy', async () => {
  setDraft('half a sentence')
  await run()
  expect(draft()).toBe('half a sentence')
  updateChatSession('lead', () => ({ draft: '', images: ['a.png'] }))
  await run()
  expect(draft()).toBe('')
  expect(offerCopy.mock.calls).toEqual(Array(2).fill([expect.stringContaining('another draft'), REPLY, 'g']))
  updateChatSession('lead', () => ({ images: [] }))
})

it('Terminal: asks the server, and leaves the composer', async () => {
  setAgentView('terminal')
  await run()
  expect(fetch).toHaveBeenCalledWith('/api/attention/draft', expect.objectContaining({ body: JSON.stringify({ generation: 'g' }) }))
  expect(draft()).toBe('')
  status = 409
  const focus = vi.fn()
  const end = onTypingGiven('lead', focus)
  await run()
  end()
  expect(focus).toHaveBeenCalledOnce()
  expect(openSession).toHaveBeenCalledTimes(2)
  expect(offerCopy).toHaveBeenCalledExactlyOnceWith('Your answer was not started: unsent text', REPLY, 'g')
})

it.each(['words of this answer', 'the field of another session'])('Terminal: a late refusal leaves the focus alone: %s', async (what) => {
  setAgentView('terminal')
  let refuse = (_: Response) => {}
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { refuse = resolve })))
  const focus = vi.fn()
  const end = onTypingGiven('lead', focus)
  const { result } = renderHook(() => useWriteAnswer(false, openSession, closeBell))
  let done: Promise<void>
  act(() => { done = result.current(item) })
  const field = document.activeElement as HTMLTextAreaElement
  const other = what.startsWith('words') ? null : catchTyping()
  if (!other) field.value = 'yes, mer'
  const focused = document.activeElement
  await act(async () => { refuse(new Response(JSON.stringify({ error: 'unsent text' }), { status: 409 })); await done })
  end()
  expect(focus).not.toHaveBeenCalled()
  if (other) expect(document.activeElement).toBe(focused)
  else expect(offerCopy).toHaveBeenCalledWith(expect.any(String), 'yes, mer')
  other?.giveBack()
})
