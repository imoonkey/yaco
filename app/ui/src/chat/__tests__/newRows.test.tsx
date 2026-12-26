// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MessageList, type MessageListProps } from '../MessageList'
import { updateChatSession } from '../sessionStore'
import { toBlocks, type ChatItem } from '../transcript'
import { firstNew, useNewRows } from '../useNewRows'

const NOW = Date.parse('2026-12-25T10:00:00Z')
const at = (seconds: number) => new Date(NOW + seconds * 1000).toISOString()
const text = (offset: number, seconds: number, kind = 'assistant'): ChatItem => ({ key: `${offset}:0`, ts: at(seconds), kind, text: `t${offset}` }) as ChatItem

let update: (items: ChatItem[], props?: Partial<MessageListProps>) => void
let unmount: () => void
function mount(items: ChatItem[]) {
  const view = (all: ChatItem[], props: Partial<MessageListProps> = {}) => (
    <MessageList
      handle="a" onAnswer={null} page={{ epoch: 1, logId: 'l', start: 0, end: Number.parseInt(all.at(-1)!.key, 10) + 1, items: all, context: {} }} sent={[]} preview={null} busy={false} turnOpen={false} work={null} running={new Set()} visible openAgent={null} onOpenAgent={() => {}}
      onOpenFile={() => {}} onNearStart={() => {}} onWantAll={() => {}} onDismiss={() => {}} onEditWaiting={null} {...props}
    />
  )
  const utils = render(view(items))
  update = (all, props) => utils.rerender(view(all, props))
  unmount = utils.unmount
}
/** The row below the line. */
const marked = () => document.querySelector('.chat-new')?.nextElementSibling?.getAttribute('data-block') ?? null
const scrollTo = (top: number) => {
  const scroller = screen.getByTestId('chat-scroller')
  Object.defineProperty(scroller, 'scrollTop', { value: top, writable: true })
  fireEvent.scroll(scroller)
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  for (const name of ['ResizeObserver', 'IntersectionObserver']) vi.stubGlobal(name, class { observe() {} disconnect() {} })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  updateChatSession('a', () => ({ place: null, leftAt: null, news: null }))
})

const OLD = [text(1, -20, 'user'), text(2, -10)]

it('a chat that opens the first time has no line, and what comes under the eyes of the user is not new', () => {
  mount(OLD)
  update([...OLD, text(3, 1)])
  expect(marked()).toBeNull()
})
it('a line is above the first row that came while the pane was not shown', () => {
  mount(OLD)
  update(OLD, { visible: false })
  const later = [...OLD, text(3, 5, 'user'), text(4, 10), text(5, 11)]
  update(later, { visible: false })
  expect(marked()).toBeNull()
  vi.setSystemTime(NOW + 20_000)
  update(later)
  expect(marked()).toBe('4:0') // Not above a message of the user.
  update([...later, text(6, 30)])
  expect(marked()).toBe('4:0')
})
it('also when the chat was closed, and it stays when the user looks away and nothing comes', () => {
  mount(OLD)
  unmount()
  vi.setSystemTime(NOW + 20_000)
  const later = [...OLD, text(3, 10)]
  mount(later)
  expect(marked()).toBe('3:0')
  update(later, { visible: false })
  update(later)
  expect(marked()).toBe('3:0')
  update(later, { visible: false })
  vi.setSystemTime(NOW + 60_000)
  update([...later, text(4, 50)])
  expect(marked()).toBe('4:0')
})
it('after nothing came, a row that comes under the eyes of the user has no line', () => {
  mount(OLD)
  update(OLD, { visible: false })
  vi.setSystemTime(NOW + 20_000)
  update(OLD)
  update([...OLD, text(3, 25)])
  expect(marked()).toBeNull()
})
it('what came while the user read further up is new when the list follows again', () => {
  mount(OLD)
  scrollTo(-500)
  vi.setSystemTime(NOW + 20_000)
  update([...OLD, text(3, 10), text(4, 12)])
  expect(marked()).toBeNull()
  scrollTo(0)
  expect(marked()).toBe('3:0')
})
it('the pill goes to the line when the new rows do not fit, and the arrow then to the end', () => {
  mount(OLD)
  scrollTo(-500)
  vi.setSystemTime(NOW + 20_000)
  update([...OLD, text(3, 10), text(4, 12)])
  const rects = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return { top: this.matches('.chat-new') ? -300 : 0, bottom: 0, height: 400, width: 400 } as DOMRect
  })
  act(() => screen.getByRole('button', { name: 'New messages' }).click())
  expect(screen.getByTestId('chat-scroller').scrollTop).toBe(-308)
  expect(marked()).toBe('3:0')
  act(() => screen.getByRole('button', { name: 'Newest messages' }).click())
  expect(screen.getByTestId('chat-scroller').scrollTop).toBe(0)
  expect(screen.queryByRole('button', { name: /Newest|New messages/ })).toBeNull()
  rects.mockRestore()
})
it('the pill does not go back to an older line when only a live text is new', () => {
  updateChatSession('a', () => ({ news: { logId: 'l', end: 0, until: 0, before: '2:0' } }))
  mount(OLD)
  scrollTo(-500)
  update(OLD, { preview: { id: 'p', text: 'goes on', startedAt: at(1), final: false } })
  const rects = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return { top: this.matches('.chat-new') ? -900 : 0, bottom: 0, height: 400, width: 400 } as DOMRect
  })
  act(() => screen.getByRole('button', { name: 'New messages' }).click())
  rects.mockRestore()
  expect(screen.getByTestId('chat-scroller').scrollTop).toBe(0)
  expect(marked()).toBe('2:0')
})
it('what came while the text of a subagent covered the chat is new', () => {
  mount(OLD)
  update(OLD, { openAgent: 'x' })
  update([...OLD, text(3, 5)], { openAgent: 'x' })
  vi.setSystemTime(NOW + 20_000)
  update([...OLD, text(3, 5)])
  expect(marked()).toBe('3:0')
})
it('the end of a turn is not new: its answer was read already', () => {
  const work = [{ key: '2:1', ts: at(-15), kind: 'tool', callId: 'c', action: 'run', name: 'Bash', summary: 'make', input: 'make' }, text(3, -10)] as ChatItem[]
  mount([OLD[0]!, ...work])
  update([OLD[0]!, ...work], { visible: false })
  vi.setSystemTime(NOW + 20_000)
  update([OLD[0]!, ...work, { key: '4:0', ts: at(5), kind: 'turn_end', durationMs: 60_000 }])
  expect(screen.getByText(/^Worked for/)).toBeTruthy()
  expect(marked()).toBeNull()
})
it('is not above the oldest row that is loaded when the first new one is further back, nor in another log', () => {
  const blocks = toBlocks([text(9, 10)])
  const mark = { end: 3, until: NOW + 20_000, before: null }
  expect(firstNew(blocks, 3, mark)).toBe('9:0')
  expect(firstNew(blocks, 4, mark)).toBeNull()
  updateChatSession('a', () => ({ leftAt: { logId: 'other', end: 3 } }))
  vi.setSystemTime(NOW + 20_000)
  mount([text(9, 10)])
  expect(marked()).toBeNull()
})

it('the live text that was on the screen is known by its words, over two absences and a prompt that came between', () => {
  const seen: (string | undefined)[] = []
  function Probe({ items, visible, text }: { items: ChatItem[]; visible: boolean; text?: string }) {
    const page = { epoch: 1, logId: 'l', start: 0, end: 10, items, context: {} }
    seen.push(useNewRows('a', page, toBlocks(items, items), undefined, visible, text).seen)
    return null
  }
  const { rerender } = render(<Probe items={OLD} visible text="t3" />)
  rerender(<Probe items={OLD} visible={false} />)
  rerender(<Probe items={OLD} visible />) // Nothing was read yet.
  rerender(<Probe items={OLD} visible={false} />)
  rerender(<Probe items={[...OLD, text(3, 5), text(4, 6)]} visible />)
  expect(seen.at(-1)).toBe('3:0')
  rerender(<Probe items={[...OLD, { ...text(3, 5), text: 't3 and much more' } as ChatItem]} visible />)
  expect(seen.at(-1)).toBeUndefined()
  rerender(<Probe items={[...OLD, text(5, 5, 'user'), text(6, 6)]} visible />)
  expect(seen.at(-1)).toBeUndefined() // It was stopped before the log had it.
})
