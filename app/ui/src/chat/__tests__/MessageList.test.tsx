// @vitest-environment jsdom
//
// What the list draws of each item, and its controls. Layout is in the e2e spec.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MessageList, type MessageListProps } from '../MessageList'
import { getChatSession, updateChatSession } from '../sessionStore'
import { placeIn } from '../storedPlace'
import { SPAN_STEP, type ChatItem, type SentMessage } from '../transcript'

const clipboard = vi.hoisted(() => ({ writeTextToClipboard: vi.fn() }))
vi.mock('../../lib/clipboard', () => clipboard)
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const item = (offset: number, content: object): ChatItem => ({ key: `${offset}:0`, ts: null, ...content }) as ChatItem
const bash = (offset: number, callId = 'c') => item(offset, { kind: 'tool', callId, action: 'run', name: 'Bash', summary: 'make', input: 'make' })
const result = (offset: number, facts: object = {}, callId = 'c') =>
  item(offset, { kind: 'tool_result', callId, text: 'the output', isError: false, ...facts })

const R = { root: '/r', folder: '/r' }
const onOpenFile = vi.fn()
function mount(items: ChatItem[], props: Partial<MessageListProps> = {}) {
  const view = (p: Partial<MessageListProps>) => (
    <MessageList
      handle="a" onAnswer={null} page={{ epoch: 1, logId: 'l', start: 0, end: 999, items, context: {} }} sent={[]} preview={null} busy={false} turnOpen={false} work={null} running={new Set()} visible openAgent={null} onOpenAgent={() => {}} place={R}
      onOpenFile={onOpenFile} onNearStart={() => {}} onWantAll={() => {}} onEditWaiting={null} onDismiss={() => {}} {...p}
    />
  )
  const utils = render(view(props))
  return { update: (p: Partial<MessageListProps>) => utils.rerender(view({ ...props, ...p })) }
}
/** A closed group has its counts first, then a file or a command. */
const button = (name: string | RegExp) => screen.getByRole('button', { name: accessible => typeof name === 'string' ? accessible.startsWith(name) && accessible[name.length] !== ',' : name.test(accessible) })
const click = (name: string | RegExp) => fireEvent.click(button(name))

class Observer {
  tell: (entries: object[]) => void
  constructor(tell: (entries: object[]) => void) { this.tell = tell }
  /** As the browser does, but only for the code blocks. */
  observe(target: Element) { if (target.tagName === 'PRE') this.tell([{ target }]) }
  unobserve() {}
  disconnect() {}
}
beforeEach(() => { for (const name of ['ResizeObserver', 'IntersectionObserver']) vi.stubGlobal(name, Observer); onOpenFile.mockReset(); clipboard.writeTextToClipboard.mockReset().mockResolvedValue(true) })
afterEach(cleanup)

it('a message that is not confirmed goes at a tap, also while the user reads further up', () => {
  const sent = [{ id: 1, text: 'x', state: 'unconfirmed', queued: false, logId: 'l', after: 1 }] as SentMessage[]
  const onDismiss = vi.fn()
  mount([item(1, { kind: 'assistant', text: 'a' })], { sent, onDismiss })
  const scroller = screen.getByTestId('chat-scroller')
  Object.defineProperty(scroller, 'scrollTop', { value: -100, writable: true })
  fireEvent.scroll(scroller)
  click('Dismiss message')
  expect(onDismiss).toHaveBeenCalledWith(1, false)
  expect(screen.queryByTestId('chat-sent')).toBeNull()
})

it('older rows come in also when the browser tells of the top before it tells of the scroll', () => {
  let isNear = false
  const watched: (() => void)[] = []
  vi.stubGlobal('IntersectionObserver', class {
    tell: () => void
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) { this.tell = () => callback([{ isIntersecting: isNear }]) }
    observe() { watched.push(this.tell); this.tell() }
    disconnect() { watched.splice(watched.indexOf(this.tell), 1) }
  })
  mount(Array.from({ length: 250 }, (_, n) => item(n + 1, { kind: 'user', text: `ask ${n}.` })))
  const scroller = screen.getByTestId('chat-scroller')
  Object.defineProperty(scroller, 'scrollTop', { value: -9000, writable: true })
  isNear = true
  act(() => watched.forEach(tell => tell()))
  fireEvent.scroll(scroller)
  expect(screen.getByText('ask 0.')).toBeTruthy()
})

it('the line of a turn, which has the last key of the turn, is no reading place', () => {
  const items = [bash(1), result(2), item(3, { kind: 'assistant', text: 'the answer' }), item(4, { kind: 'turn_end', durationMs: 60_000 }), item(5, { kind: 'user', text: 'next' })]
  const tops: Record<string, number> = { '1:0': -90, '4:0': -10, '3:0': 10, '5:0': 100 }
  const rects = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const top = tops[(this as HTMLElement).dataset.block ?? '']
    return (top === undefined ? { top: 0, bottom: 300, height: 300, width: 100 } : { top, bottom: top + 20, height: 20, width: 100 }) as DOMRect
  })
  mount(items)
  expect([...document.querySelectorAll<HTMLElement>('[data-block]')].map(block => block.dataset.block)).toEqual(['1:0', '4:0', '3:0', '5:0'])
  const scroller = screen.getByTestId('chat-scroller')
  Object.defineProperty(scroller, 'scrollTop', { value: -200, writable: true })
  fireEvent.scroll(scroller)
  cleanup()
  rects.mockRestore()
  const { place } = getChatSession('a')
  expect(place).toMatchObject({ key: '3:0', top: 10 })
  // The page after a reload, without the work of the turn: it draws no line, and has the place.
  const page = { epoch: 2, logId: 'l', start: 3, end: 999, items: items.slice(2), context: {} }
  expect(placeIn(page, { logId: 'l', end: 999, key: place!.key, top: 10, openRows: [] })).toMatchObject({ key: '3:0' })
  updateChatSession('a', () => ({ place: null }))
})

describe('the place where the user read, in a long list that opens again', () => {
  const texts = (from: number, to: number) => Array.from({ length: to - from }, (_, n) => item(from + n, { kind: 'assistant', text: `t${from + n}` }))
  const drawn = () => [...document.querySelectorAll<HTMLElement>('[data-block]')].map(block => Number.parseInt(block.dataset.block!, 10))
  const open = (items: ChatItem[]) => {
    updateChatSession('a', () => ({ place: { epoch: 1, frozen: { end: 999, sent: [], preview: null, laidFrom: 0, span: { from: 900, to: 700 } }, openRows: new Set(), key: '300:0', top: 0 } }))
    mount(items, { page: { epoch: 1, logId: 'l', start: items[0]!.key === '0:0' ? 0 : 1, end: 999, items, context: {} } })
  }
  afterEach(() => { cleanup(); updateChatSession('a', () => ({ place: null })) })

  it('draws only the rows around it', () => {
    open(texts(0, 999))
    expect(drawn()).toContain(300)
    expect(drawn().length).toBeLessThanOrEqual(300)
  })
  it('reads on when it opens at the end of its drawn part, which gives no scroll event', () => {
    vi.useFakeTimers()
    try {
      open(texts(0, 999))
      const last = drawn().at(-1)!
      act(() => { vi.advanceTimersByTime(150) })
      expect(drawn().at(-1)).toBe(last + SPAN_STEP)
    } finally { vi.useRealTimers() }
  })
  it.each([0, 400])('a list that is built without a height, %d px wide, follows the end when it gets one and all of it fits', async (width) => {
    let resize = () => {}
    vi.stubGlobal('ResizeObserver', class { constructor(run: () => void) { resize = run } observe() {} disconnect() {} })
    const size = { width, height: 0 }
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({ top: 0, bottom: size.height, ...size }) as DOMRect)
    const height = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => size.height)
    try {
      const items = texts(0, 5)
      updateChatSession('a', () => ({ place: { epoch: 1, frozen: { end: 4, sent: [], preview: null }, openRows: new Set(), key: '2:0', top: 0 } }))
      mount(items, { page: { epoch: 1, logId: 'l', start: 0, end: 5, items, context: {} } })
      expect(drawn()).toEqual([0, 1, 2, 3])
      Object.assign(size, { width: 400, height: 600 })
      await act(async () => {
        resize()
        await new Promise(requestAnimationFrame)
      })
      expect(drawn()).toEqual([0, 1, 2, 3, 4])
      expect(screen.queryByRole('button', { name: /New/ })).toBeNull()
    } finally {
      rect.mockRestore()
      height.mockRestore()
    }
  })
  it('opens at its end when the page does not reach back to it', () => {
    open(texts(939, 999))
    expect(drawn()).toEqual(texts(939, 999).map(({ key }) => Number.parseInt(key, 10)))
  })
})

it('a kind of item that this page does not know draws nothing', () => {
  mount([item(1, { kind: 'assistant', text: 'a' }), item(2, { kind: 'hologram', text: 'x' }), item(3, { kind: 'assistant', text: 'b' })])
  expect([...document.querySelectorAll<HTMLElement>('[data-block]')].map(block => block.dataset.block)).toEqual(['1:0', '3:0'])
})

describe('the preview', () => {
  const preview = { id: 'm', startedAt: '', text: 'So **far**', final: false }
  it('is the last reply, before what waits, and is drawn as its record', () => {
    const sent = [{ id: 1, text: 'and then?', state: 'pending', queued: true, logId: 'l', after: 999 }] as SentMessage[]
    const { update } = mount([item(1, { kind: 'assistant', text: 'Before' })], { preview, sent })
    const row = screen.getByTestId('chat-preview')
    expect(row.previousElementSibling!.textContent).toContain('Before')
    expect(row.nextElementSibling).toBe(screen.getByTestId('chat-sent'))
    const html = row.innerHTML
    update({ preview: null, page: { epoch: 1, logId: 'l', start: 0, end: 999, items: [item(1, { kind: 'assistant', text: 'So **far**' })], context: {} } })
    expect(screen.queryByTestId('chat-preview')).toBeNull()
    expect(document.querySelector('.chat-block')!.innerHTML).toBe(html)
  })
  it('opens its paths from where the agent worked last', () => {
    const items = [item(1, { kind: 'assistant', text: 'a' }), { ...bash(2), folder: 'sub' }, result(3)]
    const { update } = mount(items, { preview: { ...preview, text: 'See `todo.md`' } })
    const html = screen.getByTestId('chat-preview').innerHTML
    fireEvent.click(screen.getByText('todo.md'))
    expect(onOpenFile).toHaveBeenCalledWith({ name: 'todo.md', folder: `${R.folder}/sub` })
    update({ preview: null, page: { epoch: 1, logId: 'l', start: 0, end: 999, items: [...items, item(4, { kind: 'assistant', text: 'See `todo.md`', folder: 'sub' })], context: {} } })
    expect([...document.querySelectorAll('.chat-block')].at(-1)!.innerHTML).toBe(html)
  })
  it('opens them from the folder of the session when the agent went back to it', () => {
    mount([{ ...bash(1), folder: 'sub' }, result(2), bash(3, 'd'), result(4, {}, 'd')], { preview: { ...preview, text: 'See `todo.md`' } })
    fireEvent.click(screen.getByText('todo.md'))
    expect(onOpenFile).toHaveBeenCalledWith({ name: 'todo.md', folder: R.folder })
  })
  it('is above the working row', () => {
    mount([], { preview, work: { turnStart: null, statusStart: undefined, tools: [] } })
    expect(screen.getByTestId('chat-preview').nextElementSibling).toBe(screen.getByTestId('chat-working'))
  })
  it('says that a compaction runs', () => {
    mount([], { work: { turnStart: null, tools: [], compacting: true } })
    expect(screen.getByTestId('chat-working').textContent).toBe('Compacting…')
  })
  it('is no empty chat', () => {
    mount([], { preview })
    expect(screen.queryByText('No messages yet')).toBeNull()
  })
})

describe('tool calls', () => {
  it('a call with no result says so, and waits for one only while its turn goes on', () => {
    const { update } = mount([bash(1)], { turnOpen: true })
    click('Requested 1 command')
    expect(screen.getByText('No result yet')).toBeTruthy()
    update({ turnOpen: false })
    expect(screen.getByText('No result')).toBeTruthy()
  })
  it('names the edited files of a closed group, each one time with all its lines', () => {
    const edit = (at: number, path: string, added: number) => [
      item(at, { kind: 'tool', callId: path + at, action: 'edit', name: 'Edit', summary: path, path, input: '' }),
      result(at + 1, { diff: { text: '', added, removed: 1 } }, path + at),
    ]
    mount([...edit(1, '/r/a.ts', 2), ...edit(3, '/r/b.ts', 1), ...edit(5, '/r/a.ts', 3), ...edit(7, '/r/c.ts', 1)])
    expect(screen.getByTestId('chat-tool-group').textContent).toMatch(/a\.ts\+5 −2b\.ts\+1 −1\+1$/)
  })
  it('one command says what it does in place of a count', () => {
    const described = { ...bash(1), summary: 'Build the app', isDescribed: true } as ChatItem
    const { update } = mount([described], { turnOpen: true, running: new Set(['c']) })
    const row = () => screen.getByTestId('chat-tool-group').textContent
    expect(row()).toBe('RunningBuild the app')
    update({ running: new Set(), page: { epoch: 1, logId: 'l', start: 0, end: 999, items: [described, result(2)], context: {} } })
    expect(row()).toBe('Build the app')
    click('Build the app')
    expect(screen.getByLabelText('Input').textContent).toBe('make')
  })
  it('one tool of another kind is named', () => {
    mount([item(1, { kind: 'tool', callId: 'c', action: 'other', name: 'WebSearch', summary: 'median', input: 'query: median' }), result(2)])
    expect(screen.getByTestId('chat-tool-group').textContent).toBe('Used WebSearchmedian')
  })
  it('gets its result, and further calls, while the group is on the screen', () => {
    const page = (...items: ChatItem[]) => ({ page: { epoch: 1, logId: 'l', start: 0, end: 999, items, context: {} } })
    const call = bash(1)
    const { update } = mount([call], { turnOpen: true })
    update(page(call, result(2)))
    click('Ran 1 command')
    expect(screen.getByText('the output')).toBeTruthy()
    update(page(call, result(2), bash(3, 'd')))
    expect(button('Ran 1 command, requested 1 command')).toBeTruthy()
  })
  it('marks the call that runs, in its group and in its row', () => {
    const { update } = mount([bash(1), result(2), bash(3, 'd'), bash(4, 'e')], { turnOpen: true, running: new Set(['d']) })
    click('Ran 1 command, running 1, requested 1 command')
    expect(screen.getAllByRole('button', { name: /^Bash/ }).map(row => row.textContent!.includes('running'))).toEqual([false, true, false])
    update({ running: new Set() })
    expect(button('Ran 1 command, requested 2 commands')).toBeTruthy()
    expect(screen.queryByText('running')).toBeNull()
  })
  it('a group without edits ends with the file of its last call', () => {
    const read = item(3, { kind: 'tool', callId: 'd', action: 'read', name: 'Read', summary: '/r/docs/a.md', input: '', path: '/r/docs/a.md' })
    mount([bash(1), result(2), read, result(4, {}, 'd')])
    expect(screen.getByTestId('chat-tool-group').textContent).toBe('Ran 1 command, looked up 1 itema.md docs/')
  })
  it('names each file of one call that edited several', () => {
    const files = [{ path: '/r/a.ts', added: 2, removed: 1 }, { path: '/r/new.ts', added: 9, removed: 0 }]
    mount([item(1, { kind: 'tool', callId: 'c', action: 'edit', name: 'Edit', summary: 'a.ts, new.ts', input: '' }), result(2, { diff: { text: '', added: 11, removed: 1, files } })])
    expect(screen.getByTestId('chat-tool-group').textContent).toBe('Made 1 edita.ts+2 −1new.ts+9 −0')
  })
  it('a call of a turn that was interrupted does not wait in the next one', () => {
    mount([bash(1), item(2, { kind: 'interrupted' }), item(3, { kind: 'user', text: 'again' })], { turnOpen: true })
    click('Requested 1 command')
    expect(screen.getByText('No result')).toBeTruthy()
  })
  it('copies the command and the output', () => {
    mount([bash(1), result(2)])
    click('Ran 1 command')
    click('Copy input')
    expect(clipboard.writeTextToClipboard).toHaveBeenLastCalledWith('make')
    click('Copy result')
    expect(clipboard.writeTextToClipboard).toHaveBeenLastCalledWith('the output')
  })
  it('shows and copies all of a long output, and says when it cannot', async () => {
    const fetched = vi.fn().mockResolvedValueOnce(new Response('{"error":"too long"}', { status: 413 })).mockResolvedValue(new Response('all of it'))
    vi.stubGlobal('fetch', fetched)
    mount([bash(1), result(2, { text: 'start\n… [90 characters not shown]\nend', isCut: true })])
    click('Ran 1 command')
    click('Show all')
    expect((await screen.findByRole('alert')).textContent).toContain('too long')
    click('Copy result')
    await vi.waitFor(() => expect(clipboard.writeTextToClipboard).toHaveBeenLastCalledWith('all of it'))
    expect(fetched.mock.lastCall![0]).toMatch(/\/sessions\/a\/chat-texts\/l\/2\/0\/text$/)
    expect(screen.getByLabelText('Result').textContent).toBe('all of it')
    expect(screen.queryByRole('button', { name: 'Show all' })).toBeNull()
  })
  it('shows the rest of a long diff in its place', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('@@ -1 +1 @@\n+a\n+b\n+c')))
    mount([edit(1, 'a', '/r/n'), result(2, { diff: { text: '@@ -1 +1 @@\n+a\n… [3 characters not shown]\n+c', isCut: true, added: 3, removed: 0 } }, 'a')])
    click(/^Made 1 edit/)
    click('Show all')
    await vi.waitFor(() => expect(screen.getByLabelText('Diff').children).toHaveLength(4))
  })
  it('shows the pictures that the agent read, and no row for a text that is not there', () => {
    mount([item(1, { kind: 'tool', callId: 'c', action: 'read', name: 'Read', summary: '/r/a.png', input: '/r/a.png', path: '/r/a.png' }), result(2, { text: '', images: 2 })], { agent: 'x1' })
    click(/^Looked up 1 item/)
    expect([...document.querySelectorAll('img')].map(img => img.getAttribute('src'))).toEqual([0, 1].map(i => `/api/sessions/a/chat-images/l/2/${i}?agent=x1`))
    expect(screen.queryByLabelText('Result')).toBeNull()
  })
  it('shows what Codex looked at in one script below its calls, without a tap on each', () => {
    const view = (offset: number, name: string) => item(offset, { kind: 'tool', callId: name, action: 'read', name: 'View image', summary: name, input: name, path: name })
    mount([view(1, '/r/a.png'), result(1, { text: '' }, '/r/a.png'), view(3, '/r/b.png'), result(3, { text: '' }, '/r/b.png'), item(5, { kind: 'pictures', images: 2 }), view(6, '/r/c.png'), result(6, { text: '' }, '/r/c.png'), item(8, { kind: 'pictures', images: 1 })])
    expect(document.querySelectorAll('img')).toHaveLength(0)
    click(/^Looked up 3 items/)
    const order = [...document.querySelectorAll('[data-testid=chat-tool-call], img')].map(el => el.getAttribute('src')?.split('/').slice(-2).join('/') ?? el.textContent!.trim().split(' ').at(-1))
    expect(order).toHaveLength(6)
    expect(order.filter(text => /^\d+\/\d$/.test(text!))).toEqual(['5/0', '5/1', '8/0'])
    expect(order.slice(2, 4)).toEqual(['5/0', '5/1'])
    click(/a\.png/)
    expect(screen.queryByLabelText('Result')).toBeNull()
  })
  it('shows the pictures of each output, also after a text of the agent', () => {
    mount([bash(1), result(2), item(3, { kind: 'pictures', images: 1 }), item(4, { kind: 'assistant', text: 'And the next.' }), item(5, { kind: 'pictures', images: 1 })])
    click(/Ran 1 command/)
    expect([...document.querySelectorAll('img')].map(img => img.getAttribute('src')!.split('/').at(-2))).toEqual(['3', '5'])
  })
  it('shows the exit code and the duration when the log has them', () => {
    mount([bash(1), result(2, { isError: true, exitCode: 3, durationMs: 7939 })])
    click(/Ran 1 command/)
    expect(screen.getByText('exit 3 · 7.9 s')).toBeTruthy()
  })

  const edit = (offset: number, callId: string, path: string) =>
    item(offset, { kind: 'tool', callId, action: 'edit', name: 'Edit', summary: path, input: 'old_string: a\nnew_string: b', path })
  const diff = { text: '@@ -1 +1 @@\n x\n-a\n+b', added: 1, removed: 2 }

  it('an edit has the name first and the counts in its row, then its diff in place of the input', () => {
    mount([edit(1, 'a', '/r/src/notes.md'), result(2, { diff }, 'a'), bash(3), result(4)])
    click('Made 1 edit, ran 1 command')
    const row = button(/^Edit/)
    expect(row.textContent).toBe('Editnotes.md src/+1 −2')
    fireEvent.click(row)
    const lines = [...screen.getByLabelText('Diff').children].map(line => [line.getAttribute('data-line'), line.textContent])
    expect(lines).toEqual([['hunk', '@@ -1 +1 @@'], ['context', ' x'], ['removed', '-a'], ['added', '+b']])
    expect(screen.queryByLabelText('Input')).toBeNull()
    expect(screen.queryByText('the output')).toBeNull()
  })
  it('an edit alone has them in its closed row', () => {
    mount([edit(1, 'a', '/r/src/notes.md'), result(2, { diff }, 'a')])
    expect(screen.getByRole('button').textContent).toBe('Made 1 editnotes.md src/+1 −2')
  })
  it('a relative path opens the file in the folder of the session', () => {
    mount([edit(1, 'a', 'src/a.ts'), result(2, {}, 'a')], { place: { root: '/r', folder: '/r/sub' } })
    click(/^Made 1 edit/)
    click('src/a.ts')
    expect(onOpenFile).toHaveBeenCalledWith({ name: 'src/a.ts', folder: '/r/sub' })
  })
  it('a failed edit shows its error too, and one without a diff its input', () => {
    mount([edit(1, 'a', '/r/a'), result(2, { diff, isError: true }, 'a')])
    click(/Requested 1 edit.*1 failed/)
    expect(screen.getByLabelText('Diff')).toBeTruthy()
    expect(screen.getByLabelText('Result').textContent).toBe('the output')
    cleanup()
    mount([edit(1, 'a', '/r/a'), result(2, {}, 'a')])
    click(/Made 1 edit/)
    expect(screen.getByLabelText('Input')).toBeTruthy()
  })
  it('opens the file of a call, unless it is outside of the checkout', () => {
    mount([edit(1, 'a', '/r/src/a.ts'), result(2, {}, 'a')])
    click(/^Made 1 edit/)
    click('src/a.ts')
    expect(onOpenFile).toHaveBeenCalledWith({ name: '/r/src/a.ts', folder: '/r' })
    cleanup()
    mount([edit(1, 'a', '/tmp/a.ts'), result(2, {}, 'a')])
    click(/^Made 1 edit/)
    expect(screen.getByText('/tmp/a.ts')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '/tmp/a.ts' })).toBeNull()
  })
  it('a thought is a closed row of the group', () => {
    mount([bash(1), result(2), item(3, { kind: 'thought', text: '**Check it**\nIt drops lines.' })])
    click('Ran 1 command')
    expect(screen.queryByText(/It drops lines/)).toBeNull()
    click(/^Thought.*Check it$/)
    expect(screen.getByText(/It drops lines/)).toBeTruthy()
  })
})

describe('the folder of a path in a text', () => {
  const says = (offset: number, text: string, folder?: string) => item(offset, { kind: 'assistant', text, folder })
  const opened = (name: string) => { click(name); return onOpenFile.mock.lastCall![0].folder }

  it('is where the agent was when it wrote the message', () => {
    mount([says(1, '`a.md:3`', 'docs/x'), says(2, '`b.md`')])
    expect(opened('a.md:3')).toBe('/r/docs/x')
    expect(onOpenFile).toHaveBeenLastCalledWith({ name: 'a.md', folder: '/r/docs/x', line: 3 })
    expect(opened('b.md')).toBe('/r')
  })
  it('is that of a thought itself, not of its group', () => {
    const thought = (offset: number, name: string, folder?: string) => item(offset, { kind: 'thought', text: `\`${name}\``, folder })
    mount([thought(1, 'a.md', 'docs'), bash(2), thought(3, 'b.md')])
    click('Requested 1 command')
    for (const row of screen.getAllByRole('button', { name: /^Thought/ })) fireEvent.click(row)
    expect(['a.md', 'b.md'].map(opened)).toEqual(['/r/docs', '/r'])
  })
})

describe('the work of an older turn', () => {
  const says = (offset: number, text: string) => item(offset, { kind: 'assistant', text })
  const items = [item(1, { kind: 'user', text: 'go' }), says(2, 'first'), bash(3), result(4), says(5, 'done'), item(6, { kind: 'turn_end', durationMs: 134_000 }), item(7, { kind: 'user', text: 'next' })]

  it('is one line, that opens and closes it', () => {
    mount(items)
    expect(screen.queryByText('first')).toBeNull()
    expect(screen.getByText('done')).toBeTruthy()
    click('Worked for 2m 14s · 1 step · 1 message')
    expect(screen.getByText('first')).toBeTruthy()
    click('Worked for 2m 14s')
    expect(screen.queryByText('first')).toBeNull()
  })
  it('opens for a prompt that was chosen in the list, but not on the way with the arrows', async () => {
    mount(items)
    Element.prototype.scrollIntoView = () => {}
    const previous = button('Previous prompt')
    await vi.waitFor(() => expect(previous).toHaveProperty('disabled', false))
    fireEvent.click(previous)
    await vi.waitFor(() => expect(button(/Now: next$/)).toBeTruthy())
    fireEvent.click(previous)
    await vi.waitFor(() => expect(button(/Now: go$/)).toBeTruthy())
    expect(screen.queryByText('first')).toBeNull()
    click(/^Your prompts/)
    click(/^go$/)
    expect(screen.getByText('first')).toBeTruthy()
  })
})

describe('an agent of an older turn', () => {
  const says = (offset: number, text: string) => item(offset, { kind: 'assistant', text })
  const state = (offset: number, name: string) => item(offset, { kind: 'subagent_state', agentId: 'x', callId: 's', state: name })
  const items = [item(1, { kind: 'user', text: 'go' }), says(2, 'first'), bash(3), result(4), item(5, { kind: 'subagent', callId: 's', name: 'Look' }), state(6, 'running'), bash(7, 'd'), result(8, {}, 'd'), says(9, 'middle'), bash(10, 'e'), says(11, 'done'), item(12, { kind: 'user', text: 'next' })]
  const page = (all: ChatItem[]) => ({ epoch: 1, logId: 'l', start: 0, end: 999, items: all, context: {} })
  const folds = () => screen.queryAllByTestId('chat-turn-fold')

  it('stays in view while it runs, one tap opens all of the turn, and its end closes nothing', () => {
    const { update } = mount(items)
    expect(folds()).toHaveLength(2)
    expect(screen.getByTestId('chat-subagents')).toBeTruthy()
    fireEvent.click(within(folds()[0]!).getByRole('button'))
    expect([screen.queryByText('first'), screen.queryByText('middle')]).not.toContain(null)
    update({ page: page([...items, state(13, 'done')]) })
    expect(folds()).toHaveLength(1)
    expect([screen.queryByText('first'), screen.queryByText('middle')]).not.toContain(null)
  })
  it('does not fold what the user reads further up, when it ends or its process is another one', () => {
    const { update } = mount(items)
    const scroller = screen.getByTestId('chat-scroller')
    Object.defineProperty(scroller, 'scrollTop', { value: -100, writable: true })
    fireEvent.scroll(scroller)
    update({ page: { ...page([...items, state(1000, 'done')]), end: 1001 } })
    expect(folds()).toHaveLength(2)
    update({ page: page(items), process: new Date(1e12).toISOString(), running: new Set() })
    expect(folds()).toHaveLength(2)
  })
})

describe('messages', () => {
  it('says how long a turn took', () => {
    mount([bash(1), { ...item(2, { kind: 'turn_end', durationMs: 134_000 }), ts: new Date(2026, 11, 23, 14, 5).toISOString() }])
    expect(screen.getByText('Worked for 2m 14s · 14:05')).toBeTruthy()
  })

  it('has the time of an answer beside its copy button, and that of a prompt as a tooltip', () => {
    const ts = new Date(2025, 11, 23, 14, 5).toISOString()
    mount([{ ...item(1, { kind: 'user', text: 'Go.' }), ts }, { ...item(2, { kind: 'assistant', text: 'Done.' }), ts }])
    const time = document.querySelector('time')!
    expect(time.dateTime).toBe(ts)
    expect(time.textContent).toMatch(/23/) // Of another day: the date.
    expect(time.title).toMatch(/2025.*14:05/)
    expect(document.querySelector<HTMLElement>('.chat-bubble')!.title).toBe(time.title)
  })

  it('marks only the notice of an error', () => {
    mount([item(1, { kind: 'notice', text: 'Limit', isError: true }), item(2, { kind: 'notice', text: `${'x'.repeat(200)}`, isError: true }), item(3, { kind: 'notice', text: 'Done' })])
    expect([...document.querySelectorAll<HTMLElement>('.chat-notice')].map(row => row.dataset.error)).toEqual(['true', 'true', undefined])
  })

  const LONG = 'x'.repeat(601)
  it.each([['601 characters', LONG], ['9 lines', '1\n2\n3\n4\n5\n6\n7\n8\n9']])('folds a user message of %s', (_name, text) => {
    mount([item(1, { kind: 'user', text })])
    const shown = () => document.querySelector('.chat-bubble > div')!
    expect(shown().className).toBe('chat-fold')
    click('Show all')
    expect(shown().className).toBe('')
    click('Show less')
    expect(shown().className).toBe('chat-fold')
  })
  it.each(['x'.repeat(600), '1\n2\n3\n4\n5\n6\n7\n8'])('does not fold a shorter one', (text) => {
    mount([item(1, { kind: 'user', text })])
    expect(within(screen.getByTestId('chat-scroller')).queryByRole('button')).toBeNull()
  })
  it('draws the pictures of a prompt from its record, without the marks at the end, and a click shows one large', () => {
    mount([item(5, { kind: 'user', text: 'is [Image #1] better? [Image #1] [Image #2]', images: 2 }), item(9, { kind: 'user', text: '[Image #1]', images: 1 })])
    const pictures = screen.getAllByRole<HTMLImageElement>('img', { name: /^Image/ })
    expect(pictures.map(img => new URL(img.src).pathname)).toEqual(['5/0', '5/1', '9/0'].map(end => `/api/sessions/a/chat-images/l/${end}`))
    expect([...document.querySelectorAll('.chat-bubble')].map(node => node.textContent)).toEqual(['is Image #1 better?'])
    fireEvent.click(pictures[1]!)
    expect(within(screen.getByRole('dialog')).getByRole<HTMLImageElement>('img').src).toBe(pictures[1]!.src)
  })
  it('folds a message that is on its way too', () => {
    const sent: SentMessage = { id: 1, text: LONG, state: 'pending', queued: false, logId: 'l', after: 0 }
    mount([], { sent: [sent] })
    fireEvent.click(within(screen.getByTestId('chat-sent')).getByRole('button', { name: 'Show all' }))
    expect(button('Show less')).toBeTruthy()
  })

  it('closes a long notice to one row, with its outcome', () => {
    const text = 'Background command "cd /r\nmake all\nmake test" completed (exit code 0)'
    mount([item(1, { kind: 'notice', text })])
    expect(button('Background command "cd /r completed (exit code 0)').getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText(/make all/)).toBeNull()
    click(/^Background command/)
    expect(screen.getByText(/make all/).textContent).toBe(text)
    click(/^Background command/)
    expect(screen.queryByText(/make all/)).toBeNull()
  })
  it.each([['y'.repeat(161), 1], ['y'.repeat(160), 0]])('a notice of one line is closed above 160 characters', (text, buttons) => {
    mount([item(1, { kind: 'info', text })])
    expect(screen.queryAllByRole('button')).toHaveLength(buttons)
  })

  it('copies the source of a message, and the text of a code block', () => {
    const text = 'A **b**:\n\n```ts\nconst a = "<b>"\n```'
    mount([item(1, { kind: 'assistant', text })])
    click('Copy message')
    expect(clipboard.writeTextToClipboard).toHaveBeenLastCalledWith(text)
    click('Copy code')
    expect(clipboard.writeTextToClipboard).toHaveBeenLastCalledWith('const a = "<b>"')
  })
  it('wraps the lines of a code block, when one is longer than the block', () => {
    const box = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.textContent!.length > 100 ? 1 : 0 })
    mount([item(1, { kind: 'assistant', text: `\`\`\`\n${'x'.repeat(200)}\n\`\`\`\n\n\`\`\`\nshort\n\`\`\`` })])
    const wrap = button('Wrap lines')
    fireEvent.click(wrap)
    expect(wrap.getAttribute('aria-pressed')).toBe('true')
    expect(wrap.closest('.chat-code')!.hasAttribute('data-wrapped')).toBe(true)
    fireEvent.click(wrap)
    expect(wrap.closest('.chat-code')!.hasAttribute('data-wrapped')).toBe(false)
    box.mockRestore()
  })
  it('offers no wrap for a block that fits', () => {
    mount([item(1, { kind: 'assistant', text: `\`\`\`\n${'x'.repeat(200)}\n\`\`\`` })])
    expect(screen.queryByRole('button', { name: 'Wrap lines' })).toBeNull()
  })
  it('opens a file that the text names, at its line', () => {
    mount([item(1, { kind: 'assistant', text: 'See `src/a.ts:12`.' })])
    click('src/a.ts:12')
    expect(onOpenFile).toHaveBeenCalledWith({ name: 'src/a.ts', folder: '/r', line: 12 })
  })
})

describe('the prompt bar', () => {
  beforeEach(() => vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} }))
  afterEach(() => vi.unstubAllGlobals())
  const items = [item(1, { kind: 'user', text: 'first' }), item(2, { kind: 'assistant', text: 'reply' }), item(3, { kind: 'agent', from: 'w-login', text: 'Done.' }), item(4, { kind: 'user', text: 'second' })]
  const page = (start: number) => ({ epoch: 1, logId: 'l', start, end: 999, items, context: {} })
  const list = () => screen.queryByRole('group', { name: 'Your prompts' })

  it('is not there without a prompt', () => {
    mount([item(1, { kind: 'assistant', text: 'reply' })])
    expect(screen.queryByRole('button', { name: /^Your prompts/ })).toBeNull()
  })
  it('lists the prompts, and wants older ones only while the list is open', () => {
    const onWantAll = vi.fn()
    mount(items, { page: page(500), onWantAll })
    expect(onWantAll).not.toHaveBeenCalled()
    click(/^Your prompts/)
    expect(within(list()!).getAllByRole('button').map(row => row.textContent)).toEqual(['first', 'second'])
    expect(within(list()!).getByRole('status').textContent).toBe('Loading earlier prompts…')
    expect(onWantAll.mock.calls).toEqual([[true]])
    fireEvent.keyDown(list()!, { key: 'Escape' })
    expect(list()).toBeNull()
    expect(onWantAll).toHaveBeenLastCalledWith(false)
  })
  it('wants nothing when all is loaded, and closes on a tap elsewhere', () => {
    const onWantAll = vi.fn()
    mount(items, { onWantAll })
    click(/^Your prompts/)
    expect(within(list()!).queryByRole('status')).toBeNull()
    fireEvent.pointerDown(screen.getByTestId('chat-scroller'))
    expect(list()).toBeNull()
    expect(onWantAll).not.toHaveBeenCalled()
  })
})

describe('a message of another agent', () => {
  const agent = (text: string) => item(1, { kind: 'agent', from: 'w-login', text })
  it('is a row with its sender, and no bubble', () => {
    mount([agent('Done.')])
    expect(document.querySelector('[data-chat-kind="agent"]')!.textContent).toContain('w-login Done.')
    expect(screen.getByRole('img', { name: 'Message from' })).toBeTruthy()
    expect(document.querySelector('.chat-bubble')).toBeNull()
  })
  it('shows its first line, and all of it after a click', () => {
    mount([agent('Done.\nThe report is in report.md')])
    expect(screen.queryByText(/report\.md/)).toBeNull()
    click(/w-login Done\./)
    expect(screen.getByText(/report\.md/)).toBeTruthy()
  })
})

describe('the name on a message of another agent', () => {
  const open = vi.fn()
  const agent = (text: string) => item(1, { kind: 'agent', from: 'w-login', text })
  beforeEach(() => open.mockReset())
  it.each(['Done.', 'Done.\nThe report is in report.md'])('opens its session when it lives: %j', (text) => {
    mount([agent(text)], { peers: { opens: (name: string) => name === 'w-login', open } })
    fireEvent.click(screen.getByRole('button', { name: 'Open session w-login' }))
    expect(open).toHaveBeenCalledWith('w-login', null)
    expect(screen.queryByText(/report\.md/)).toBeNull()
  })
  it('leaves the rest of the row for its text', () => {
    mount([agent('Done.\nThe report is in report.md')], { peers: { opens: (name: string) => name === 'w-login', open } })
    click(/w-login Done\./)
    expect(screen.getByText(/report\.md/)).toBeTruthy()
    expect(open).not.toHaveBeenCalled()
  })
  it('is text when the session has ended', () => {
    mount([agent('Done.')], { peers: { opens: () => false, open } })
    expect(screen.queryByRole('button', { name: /w-login/ })).toBeNull()
  })
})

describe('the way back to the end', () => {
  const scrollTo = (top: number) => {
    const scroller = screen.getByTestId('chat-scroller')
    Object.defineProperty(scroller, 'scrollTop', { value: top, writable: true, configurable: true })
    fireEvent.scroll(scroller)
  }
  const pill = () => document.querySelector('.chat-pill')
  const items = [item(1, { kind: 'assistant', text: 'a' })]
  it('is an arrow as soon as the user reads further up, and has words only for news', () => {
    const { update } = mount(items)
    expect(pill()).toBeNull()
    scrollTo(-100)
    expect(screen.getByRole('button', { name: 'Newest messages' }).textContent).toBe('')
    update({ page: { epoch: 1, logId: 'l', start: 0, end: 1999, items: [...items, item(1000, { kind: 'assistant', text: 'b' })], context: {} } })
    expect(pill()!.textContent).toBe('New messages ')
    fireEvent.click(pill()!)
    expect(pill()).toBeNull()
  })
  it('does not take the focus from the message that the user writes', () => {
    mount(items)
    scrollTo(-100)
    expect(fireEvent.mouseDown(pill()!)).toBe(false)
  })
})

it('the messages have a name, and "Copy message" is no stop of the Tab key', () => {
  mount([item(1, { kind: 'assistant', text: 'a' })])
  expect(within(screen.getByRole('region', { name: 'Conversation' })).getByRole('button', { name: 'Copy message' }).tabIndex).toBe(-1)
})
