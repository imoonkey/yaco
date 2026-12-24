// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { holdPage, newestPart } from '../pageCache'
import { getChatSession, updateChatSession } from '../sessionStore'
import { mergeOlder, type ChatItem, type SentMessage, type Transcript } from '../transcript'

/** One log record of 10 bytes with `parts` items. */
const record = (n: number, parts = 1): ChatItem[] =>
  Array.from({ length: parts }, (_, i) => ({ key: `${n * 10}:${i}`, ts: null, kind: 'assistant', text: `${n}.${i}` }))
const pageOf = (items: ChatItem[], start = 0): Transcript => ({ logId: 'log', items, start, end: 9999, epoch: 3 })
const records = (count: number) => Array.from({ length: count }, (_, n) => record(n)).flat()
const waiting: SentMessage = { id: 1, text: 'go', state: 'pending', queued: false, logId: 'log', after: 9999 }

describe('newestPart', () => {
  it('leaves a page of up to 60 items as it is', () => {
    const page = pageOf(records(60))
    expect(newestPart(page)).toBe(page)
    const empty = pageOf([])
    expect(newestPart(empty)).toBe(empty)
  })
  it('starts at the oldest record that it keeps, so the older page still joins', () => {
    const cut = newestPart(pageOf(records(100)))
    expect(cut).toMatchObject({ start: 400, end: 9999, epoch: 3 })
    expect(cut.items).toHaveLength(60)
    const older = { logId: 'log', items: records(40), start: 0, end: 400 }
    expect(mergeOlder(cut, older)!.items).toEqual(records(100))
  })
  it('does not start inside a branch that was left', () => {
    const prompt = (n: number): ChatItem => ({ key: `${n * 10}:0`, ts: null, kind: 'user', text: `p${n}`, parentId: 'x' })
    const items = [...records(30), prompt(30), ...records(80).slice(31), prompt(80), ...records(100).slice(81)]
    const cut = newestPart(pageOf(items)) // 20 live ones from the new prompt on, so 40 before the left one, of 30.
    expect(cut.start).toBe(0)
    const longer = [...records(80), prompt(80), ...records(130).slice(81), prompt(130), ...records(150).slice(131)]
    expect(newestPart(pageOf(longer)).start).toBe(400)
  })
  it('never cuts a record in two', () => {
    const items = [...record(0), ...record(1, 5), ...records(60).slice(2)] // 58 single items after the 5.
    const cut = newestPart(pageOf(items))
    expect(cut.start).toBe(10)
    expect(cut.items).toHaveLength(63)
  })
})

describe('holdPage', () => {
  const chats = Array.from({ length: 12 }, (_, i) => `s-${i}`)
  const page = (handle: string) => getChatSession(handle).page
  const visit = (handle: string) => {
    const release = holdPage(handle)
    updateChatSession(handle, () => ({ page: pageOf(records(100)) }))
    return release
  }
  beforeEach(() => {
    for (const handle of chats) updateChatSession(handle, () => ({ sent: [], page: null }))
  })

  it('cuts the page of a closed chat and keeps those of the 10 closed last', () => {
    for (const handle of chats) visit(handle)()
    expect(chats.map(handle => page(handle)?.items.length)).toEqual([undefined, undefined, ...Array<number>(10).fill(60)])
  })
  it('an open chat keeps its whole page, however many others close', () => {
    visit('s-0')()
    const release = visit('s-0')
    for (const handle of chats.slice(1)) visit(handle)()
    expect(page('s-0')?.items).toHaveLength(100)
    release()
    expect(page('s-0')?.items).toHaveLength(60)
  })
  it('a page that a sent message waits on stays whole', () => {
    const release = visit('s-0')
    updateChatSession('s-0', () => ({ sent: [waiting] }))
    release()
    for (const handle of chats.slice(1)) visit(handle)()
    expect(page('s-0')?.items).toHaveLength(100)
  })
})
