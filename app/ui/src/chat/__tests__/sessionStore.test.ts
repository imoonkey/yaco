// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { chatOwner, getChatSession, renameChatSessions, updateChatSession } from '../sessionStore'
import { unsettled, type Transcript } from '../transcript'
import { attachFiles } from '../images'

const uploadImage = vi.hoisted(() => vi.fn())
vi.mock('../../hooks/useApi', () => ({ uploadImage }))

let n = 0
/** Names that no test used before: the store lives as long as the page. */
const names = (...keys: string[]) => { n++; return keys.map(key => `${key}-${n}`) }
const write = (handle: string, draft: string) => updateChatSession(handle, () => ({ draft }))
const draft = (handle: string) => getChatSession(handle).draft
const stored = (handle: string) => localStorage.getItem(`yaco-chat-draft:${handle}`)

/** `byOther`: another window has moved what is stored. */
const rename = (names: [string, string][], byOther = false) => {
  const renames = new Map(names)
  renameChatSessions(renames, byOther ? new Map() : renames)
}

beforeEach(() => { localStorage.clear() })

describe('a renamed session', () => {
  it('takes its draft, its images and its sent messages, and a new one with the old name gets none', () => {
    const [a, b] = names('a', 'b')
    const sent = [{ id: 1, text: 'go', state: 'pending' as const, queued: false, logId: null, after: 0 }]
    updateChatSession(a, () => ({ draft: 'text', images: ['i.png'], sent }))
    rename([[a, b]])
    expect(getChatSession(b)).toMatchObject({ draft: 'text', images: ['i.png'], sent })
    expect(getChatSession(a)).toMatchObject({ draft: '', images: [], sent: [] })
    expect(Object.keys(localStorage).sort()).toEqual([`yaco-chat-draft:${b}`, `yaco-chat-images:${b}`, `yaco-chat-sent:${b}`])
  })

  it('takes the marks of what is new, also when nothing else is there', () => {
    const [a, b] = names('a', 'b')
    const marks = { leftAt: { logId: 'l', end: 5 }, news: { logId: 'l', end: 2, until: 9, before: null } }
    updateChatSession(a, () => marks)
    rename([[a, b]])
    expect(getChatSession(b)).toMatchObject(marks)
  })

  it('takes its half-made answers, and the storage holds those of the newest five prompts', () => {
    const [a, b] = names('a', 'b')
    const choice = (text: string) => [{ options: [], other: true, text }]
    for (const id of ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']) updateChatSession(a, s => ({ choices: { ...s.choices, [id]: choice(id) } }))
    const kept = JSON.parse(localStorage.getItem(`yaco-chat-choices:${a}`)!) as [string, unknown][]
    expect(kept.map(([id]) => id)).toEqual(['p2', 'p3', 'p4', 'p5', 'p6'])
    rename([[a, b]])
    expect(getChatSession(b).choices.p6).toEqual(choice('p6'))
    expect(localStorage.getItem(`yaco-chat-choices:${a}`)).toBeNull()
  })

  it('takes a draft that this page did not load yet', () => {
    const [a, b] = names('a', 'b')
    localStorage.setItem(`yaco-chat-draft:${a}`, 'from before the reload')
    rename([[a, b]])
    expect(draft(b)).toBe('from before the reload')
    expect(draft(a)).toBe('')
  })

  it('a second report of the rename, or the one of another window, loses nothing', () => {
    const [a, b] = names('a', 'b')
    write(a, 'text')
    rename([[a, b]])
    getChatSession(a) // As a pane that still shows the old name.
    rename([[a, b]])
    expect([draft(b), stored(b)]).toEqual(['text', 'text'])

    const [c, d] = names('c', 'd')
    getChatSession(c)
    localStorage.setItem(`yaco-chat-draft:${d}`, 'moved by another window')
    rename([[c, d]], true)
    expect(draft(d)).toBe('moved by another window')
  })

  it('takes nothing of a new session with the old name, when another window has moved the draft', () => {
    const [a, b] = names('a', 'b')
    write(a, 'one')
    localStorage.setItem(`yaco-chat-draft:${b}`, 'one, longer')
    localStorage.setItem(`yaco-chat-draft:${a}`, 'of the new a')
    rename([[a, b]], true)
    expect([stored(a), stored(b)]).toEqual(['of the new a', 'one, longer'])
    expect(draft(a)).toBe('of the new a')
  })

  it('takes the text that another window wrote last', () => {
    const [a, b] = names('a', 'b')
    write(a, 'one')
    localStorage.setItem(`yaco-chat-draft:${a}`, 'one, longer')
    rename([[a, b]])
    expect([draft(b), stored(b)]).toEqual(['one, longer', 'one, longer'])
  })

  it('a window that comes second shows what the first one stored, and its send goes on', () => {
    const [p, q] = names('p', 'q')
    const message = { id: 7, text: 'go', state: 'sending' as const, queued: false, logId: null, after: 0 }
    updateChatSession(p, () => ({ draft: 'of p', sent: [message] }))
    write(q, 'of q')
    for (const key of ['draft', 'sent']) localStorage.removeItem(`yaco-chat-${key}:${p}`)
    localStorage.setItem(`yaco-chat-draft:${q}`, 'of q\nof p')
    localStorage.setItem(`yaco-chat-sent:${q}`, JSON.stringify([message]))
    rename([[p, q]], true)
    expect(getChatSession(q)).toMatchObject({ draft: 'of q\nof p', sent: [{ id: 7, state: 'sending' }] })
    expect(getChatSession(q).sent).toHaveLength(1)
    expect(stored(q)).toBe('of q\nof p')
  })

  it('the messages that another window sent move too', () => {
    const [a, b] = names('a', 'b')
    getChatSession(a)
    localStorage.setItem(`yaco-chat-sent:${a}`, JSON.stringify([{ id: 8, text: 'go', state: 'pending', queued: false, logId: null, after: 0 }]))
    rename([[a, b]])
    expect(getChatSession(b).sent).toMatchObject([{ id: 8 }])
    expect(localStorage.getItem(`yaco-chat-sent:${b}`)).toContain('"id":8')
  })

  it('replaces nothing that the new name holds', () => {
    const [p, q] = names('p', 'q')
    updateChatSession(p, () => ({ draft: 'of p', images: ['p.png'] }))
    write(q, 'of q')
    rename([[p, q]])
    expect(getChatSession(q)).toMatchObject({ draft: 'of q\nof p', images: ['p.png'] })
    expect(stored(q)).toBe('of q\nof p')
  })

  it('two sessions can take the name of each other', () => {
    const [a, b, c] = names('a', 'b', 'c')
    write(a, 'one')
    write(b, 'two')
    rename([[a, b], [b, c]])
    expect([a, b, c].map(draft)).toEqual(['', 'one', 'two'])
    rename([[c, b], [b, c]])
    expect([b, c].map(draft)).toEqual(['two', 'one'])
    expect([b, c].map(stored)).toEqual(['two', 'one'])
  })

  it('what was under way ends under the new name', async () => {
    const [a, b] = names('a', 'b')
    let uploaded = (_: string) => {}
    uploadImage.mockReturnValue(new Promise<string>((resolve) => { uploaded = resolve }))
    const attached = attachFiles(a, [new File(['x'], 'x.png')])
    const owner = chatOwner(a)
    rename([[a, b]])
    uploaded('x.png')
    await attached
    expect(getChatSession(b)).toMatchObject({ images: ['x.png'], uploading: 0 })
    expect(getChatSession(a)).toMatchObject({ images: [], uploading: 0 })
    expect([owner.name, chatOwner(a).name]).toEqual([b, a])
  })
})

it('the draft follows a rename also when the browser cannot move the reading place', () => {
  updateChatSession('old', () => ({ draft: 'my words' }))
  sessionStorage.setItem('yaco-chat-place:old', '{}')
  const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    renameChatSessions(new Map([['old', 'a-much-longer-name']]), new Map())
    expect(getChatSession('a-much-longer-name').page).toBeNull()
    expect(warn).toHaveBeenCalled()
  } finally { full.mockRestore(); warn.mockRestore() }
})

it('a message that Edit took back during a reload stays, also when the log says that it is gone', () => {
  localStorage.setItem('yaco-chat-sent:reload-1', JSON.stringify([{ id: 1, text: 'one', state: 'pending', queued: true, returns: true, logId: 'l', after: 10 }]))
  const { sent } = getChatSession('reload-1')
  expect(sent).toMatchObject([{ state: 'unconfirmed', returns: true }])
  const page = { logId: 'l', start: 0, end: 40, items: [{ key: '30:0', ts: null, kind: 'taken_back', text: 'one' }] } as unknown as Transcript
  expect(unsettled(sent, page)).toBe(sent)
})
