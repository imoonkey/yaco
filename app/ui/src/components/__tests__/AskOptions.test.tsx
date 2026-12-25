// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { NotificationBell } from '../NotificationBell'
import type { AttentionItem } from '../../hooks/useAttention'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

const question = (id: string, options: { label: string; final?: true }[]): AttentionItem => ({
  generation: id, type: 'session_ask', tier: 'action', group: 'needs-you', subject: { kind: 'session', project: 'p', sessionName: 'lead' },
  title: 'Asks you', message: `Question ${id}?`, tsMs: Date.now(), count: 1, interrupt: false, ask: { options, otherwise: 'It stays open', reply: `> Question ${id}?\nMy answer: ` },
})
const A = question('a', [{ label: 'Merge now' }, { label: 'Leave it' }])
const B = question('b', [{ label: 'Delete, final', final: true }, { label: 'Keep' }])

const dismiss = vi.fn()
const click = vi.fn()
const writeAnswer = vi.fn()
const bell = (needsYou: AttentionItem[]) => (
  <NotificationBell
    snapshot={{ needsYou, ready: [], recentDone: [], badgesByProject: {}, badgesBySession: {}, global: { count: needsYou.length, color: 'orange' }, withParent: [] }}
    onItemClick={click} onWriteAnswer={writeAnswer} ackSession={vi.fn()} ackTask={vi.fn()} dismissNeedsYou={dismiss} clear={vi.fn()} requestPermission={vi.fn()}
    voiceReadback={{ supported: false } as never} open onOpenChange={vi.fn()}
  />
)
let answerStatus = 204
let scrolled = 0
const answers = () => vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/attention/answer').map(([, init]) => JSON.parse(String(init?.body)))
const tap = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

beforeEach(() => {
  vi.useFakeTimers()
  answerStatus = 204
  scrolled = 0
  // jsdom has no layout: each row is 100 px high, and one with two lines 200.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const rows = [...document.querySelectorAll('.notif-row')]
    const above = rows.slice(0, rows.indexOf(this.closest('.notif-row')!))
    return { top: above.reduce((sum, row) => sum + (row.textContent!.includes('two lines') ? 200 : 100), -scrolled) } as DOMRect
  })
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === '/api/attention/answer'
    ? new Response(answerStatus === 204 ? null : JSON.stringify({ error: 'the input box has unsent text' }), { status: answerStatus })
    : Response.json({ recent: [] }))))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); vi.clearAllMocks(); vi.restoreAllMocks() })

describe('a question of an agent in the bell', () => {
  it('sends the tapped option once, and does not open the session', async () => {
    render(bell([A]))
    expect(screen.getByText('No answer: It stays open')).toBeTruthy()
    await wait(600)
    tap('Leave it')
    tap('Merge now')
    await wait(0)
    expect(answers()).toEqual([{ generation: 'a', option: 1 }])
    expect(click).not.toHaveBeenCalled()
  })

  it('has one way to write an answer, with and without options, and it answers nothing itself', async () => {
    const open = question('c', [])
    render(bell([A, open]))
    const buttons = screen.getAllByRole('button', { name: 'Write an answer' })
    fireEvent.click(buttons[0]!)
    expect(writeAnswer).not.toHaveBeenCalled()
    await wait(600)
    buttons.forEach((button) => fireEvent.click(button))
    expect(writeAnswer.mock.calls).toEqual([[A], [open]])
    expect(answers()).toEqual([])
    expect(click).not.toHaveBeenCalled()
  })

  it('ignores a tap just after the list moved', async () => {
    const { rerender } = render(bell([A, B]))
    tap('Merge now')
    await wait(600)
    rerender(bell([B]))
    tap('Keep')
    expect(answers()).toEqual([])
    await wait(600)
    tap('Keep')
    expect(answers()).toEqual([{ generation: 'b', option: 1 }])
  })

  it('stays open to a tap while the list changes and its row does not move', async () => {
    const blocked = (generation: string) => ({ ...A, generation, ask: undefined }) as AttentionItem
    const { rerender } = render(bell([blocked('old-0'), A]))
    for (let i = 1; i <= 4; i++) {
      await wait(300)
      rerender(bell([blocked(`old-${i}`), A, ...(i % 2 ? [B] : [])]))
    }
    tap('Merge now')
    expect(answers()).toEqual([{ generation: 'a', option: 0 }])
  })

  it('ignores a tap after a row came to the place that the question had before a scroll', async () => {
    const { rerender } = render(bell([B, A]))
    await wait(600)
    scrolled = 100
    fireEvent.scroll(document.body)
    expect(screen.getByRole('button', { name: 'Merge now' }).getAttribute('aria-disabled')).toBe('false') // A scroll of the user locks nothing.
    rerender(bell([{ ...B, generation: 'c' }, B, A]))
    tap('Merge now')
    expect(answers()).toEqual([])
  })

  it('has no error when the browser scrolls as a question goes', async () => {
    const errors = vi.fn()
    window.addEventListener('error', errors)
    const { rerender } = render(bell([A]))
    // Like the scroll of a list that got shorter: after React removed the row, before its passive effects.
    const remove = vi.spyOn(Node.prototype, 'removeChild').mockImplementation(function (this: Node, child: Node) {
      (child as ChildNode).replaceWith()
      window.dispatchEvent(new Event('scroll'))
      return child as never
    })
    rerender(bell([]))
    remove.mockRestore()
    window.removeEventListener('error', errors)
    expect(errors).not.toHaveBeenCalled()
  })

  it('ignores a tap after a row above got higher', async () => {
    const blocked = (notice: string) => ({ ...A, generation: 'old', type: 'session_blocked', ask: undefined, message: notice, notice }) as AttentionItem
    const { rerender } = render(bell([blocked('short'), A]))
    await wait(600)
    rerender(bell([blocked('two lines'), A]))
    tap('Merge now')
    expect(answers()).toEqual([])
  })

  it('starts the time again when a list goes and comes back', async () => {
    const { rerender } = render(bell([A]))
    await wait(600)
    rerender(bell([B, A]))
    rerender(bell([A]))
    tap('Merge now')
    expect(answers()).toEqual([])
  })

  it('highlights the advice, and never an option that is final', () => {
    render(bell([A, B]))
    const isHighlighted = (name: string) => screen.getByRole('button', { name }).style.color !== ''
    expect(['Merge now', 'Leave it', 'Delete, final', 'Keep'].map(isHighlighted)).toEqual([true, false, false, false])
  })

  it('keeps the row and says why when the answer is refused', async () => {
    answerStatus = 409
    render(bell([A]))
    await wait(600)
    tap('Merge now')
    await wait(0)
    expect(toast.error).toHaveBeenCalledWith('Failed to send the answer: the input box has unsent text', { id: 'a' })
    expect(screen.getByRole('button', { name: 'Merge now' })).toHaveProperty('disabled', false)
  })

  it('asks what became of an answer when the connection is lost: a second tap could answer twice', async () => {
    let isBack = false
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (!isBack) throw new TypeError('Failed to fetch')
      return Response.json(url.startsWith('/api/requests/') ? { answer: { status: 200, body: {} } } : {})
    }))
    render(bell([A]))
    await wait(600)
    tap('Merge now')
    await wait(60_000)
    expect(screen.getByRole('button', { name: 'Merge now' })).toHaveProperty('disabled', true)
    isBack = true
    await wait(3000)
    expect(vi.mocked(fetch).mock.lastCall![0]).toMatch('/api/requests/')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('stays when all is marked as read, and goes with its own X', () => {
    const blocked = { ...A, generation: 'b', ask: undefined, subject: { ...A.subject, sessionName: 'blocked' } } as AttentionItem
    const view = render(bell([A, blocked]))
    tap('Mark all read')
    expect(dismiss.mock.calls).toEqual([[blocked]])
    view.rerender(bell([A]))
    tap('Dismiss')
    expect(dismiss).toHaveBeenCalledWith(A)
  })
})
