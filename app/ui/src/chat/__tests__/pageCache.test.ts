// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { holdPage, newestPart } from '../pageCache'
import { getChatSession, renameChatSessions, updateChatSession } from '../sessionStore'
import { mergeOlder, type ChatItem, type SentMessage, type Transcript } from '../transcript'

/** One log record of 10 bytes with `parts` items. */
const record = (n: number, parts = 1): ChatItem[] =>
  Array.from({ length: parts }, (_, i) => ({ key: `${n * 10}:${i}`, ts: null, kind: 'assistant', text: `${n}.${i}` }))
const pageOf = (items: ChatItem[], start = 0): Transcript => ({ logId: 'log', items, start, end: 9999, epoch: 3, context: {} })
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
    const older = { logId: 'log', items: records(40), start: 0, end: 400, context: {} }
    expect(mergeOlder(cut, older)!.items).toEqual(records(100))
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
    for (const handle of chats) updateChatSession(handle, () => ({ sent: [], page: null, place: null }))
  })

  it('keeps the place of a chat that closed away from its end, until 10 others have closed', () => {
    const [first, ...others] = chats as [string, ...string[]]
    const release = visit(first)
    updateChatSession(first, () => ({ place: { epoch: 3, frozen: { end: 9999, sent: [], preview: null }, openRows: new Set(), key: '100:0', top: 0 } }))
    release()
    expect(page(first)?.items).toHaveLength(90)

    for (const handle of others) visit(handle)()
    expect(getChatSession(first)).toMatchObject({ page: null, place: null })
  })
  it('keeps the newest part for a place in a live text', () => {
    updateChatSession('s-0', () => ({ page: pageOf(records(200)), place: { epoch: 3, frozen: { end: 2000, sent: [], preview: null }, openRows: new Set(), key: 'live', top: 0 } }))
    holdPage('s-0')()
    expect(getChatSession('s-0').page!.items).toHaveLength(60)
    expect(getChatSession('s-0').page!.start).toBe(1400)
  })
  it('keeps what is below the place where the user read, up to a limit', () => {
    const readAt = (n: number) => {
      const release = holdPage('s-0')
      updateChatSession('s-0', () => ({ page: pageOf(records(8000)), place: { epoch: 3, frozen: { end: 99999, sent: [], preview: null }, openRows: new Set(), key: `${n * 10}:0`, top: 0 } }))
      release()
      return getChatSession('s-0')
    }
    const near = readAt(3100)
    expect(near.page).toMatchObject({ start: 31000 })
    expect(near.page!.items).toHaveLength(4900)
    expect(near.place).toMatchObject({ key: '31000:0' })
    expect(readAt(7990).page!.items).toHaveLength(60)
    const far = readAt(2999)
    expect(far.page!.items).toHaveLength(60)
    expect(far.place).toBeNull()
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
  it('a message that waits for the log keeps what came since it was sent, and its page is not dropped', () => {
    const close = (sent: SentMessage) => {
      const release = visit('s-0')
      updateChatSession('s-0', () => ({ sent: [sent] }))
      release()
      return page('s-0')
    }
    expect(close(waiting)!.items).toHaveLength(60)
    expect(close({ ...waiting, after: 200 })).toMatchObject({ start: 200 })
    expect(close({ ...waiting, after: 200, state: 'unconfirmed' })!.items).toHaveLength(60)
    expect(close({ ...waiting, after: 205, logId: 'old' })!.start).toBe(400)
    for (const handle of chats.slice(1)) visit(handle)()
    expect(page('s-0')!.items).toHaveLength(60)
    updateChatSession('s-0', () => ({ sent: [] }))
    visit('s-1')()
    expect(page('s-0')).toBeNull()
  })
  it('a message whose place is inside a record keeps that record, so the older page still joins', () => {
    const release = visit('s-0')
    updateChatSession('s-0', () => ({ sent: [{ ...waiting, after: 201 }] }))
    release()
    expect(page('s-0')).toMatchObject({ start: 200 })
    expect(page('s-0')!.items).toHaveLength(80)
  })
  it('a message that waits for a long time does not lose the place of the reader near the end', () => {
    const place = { epoch: 3, frozen: { end: 99999, sent: [], preview: null }, openRows: new Set<string>(), key: '79000:0', top: 0 }
    updateChatSession('s-0', () => ({ page: pageOf(records(8000)), sent: [{ ...waiting, after: 10000 }], place }))
    holdPage('s-0')()
    expect(getChatSession('s-0')).toMatchObject({ page: { start: 10000 }, place })
  })
  it('a closed chat that has a new name is still one of the 10', () => {
    visit('s-0')()
    renameChatSessions(new Map([['s-0', 'renamed']]), new Map())
    expect(page('renamed')?.items).toHaveLength(60)
    for (const handle of chats.slice(1, 11)) visit(handle)()
    expect(page('renamed')).toBeNull()
  })
  it('a closed chat that takes the name of an open one does not drop its page', () => {
    visit('s-0')()
    const release = visit('open')
    renameChatSessions(new Map([['s-0', 'open']]), new Map())
    for (const handle of chats.slice(1)) visit(handle)()
    expect(page('open')?.items).toHaveLength(100)
    release()
  })
})
