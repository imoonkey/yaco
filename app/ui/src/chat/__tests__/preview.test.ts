// When the text that is written now is drawn, and when its log record is there in its place.
import { describe, expect, it } from 'vitest'
import type { LiveTurn } from '../live'
import { previewOf } from '../preview'
import type { ChatItem, ChatPage } from '../transcript'

const at = (s: number) => new Date(Date.UTC(2026, 11, 23, 10) + s * 1000).toISOString()
const says = (s: number, text: string): ChatItem => ({ key: `${1000 + s}:0`, ts: at(s), kind: 'assistant', text })
const page = (items: ChatItem[], start = 0): ChatPage => ({ logId: 'l', start, end: 9999, items, context: {} })
/** A turn from 0 s on, with a message from `s` on. */
const live = (s: number, text: string, final = false, turnStart = 0): LiveTurn =>
  ({ turn: 'A', startedAt: at(turnStart), tools: [], text: { id: 'm', startedAt: at(s), text, final } })
const shown = (turn: LiveTurn | null, ...items: ChatItem[]) => previewOf(turn, page(items))?.text ?? null

describe('previewOf', () => {
  it('shows the text until its record is there', () => {
    expect(shown(live(10, 'Hel'))).toBe('Hel')
    expect(shown(live(10, 'Hello.', true))).toBe('Hello.')
    expect(shown(live(10, 'Hello.', true), says(11, 'Hello.'))).toBeNull()
  })
  it('hides a part of the text when the record is there first', () => {
    expect(shown(live(10, 'Hel'), says(11, 'Hello.'))).toBeNull()
    expect(shown(live(10, 'Hello.'), says(11, 'Hello.'))).toBeNull() // The last piece has no text.
  })
  it('does not depend on space at the ends', () => {
    expect(shown(live(10, 'Hello.\n\n', true), says(11, '\nHello.'))).toBeNull()
    expect(shown(live(10, ' \n'))).toBeNull()
    // Four spaces would be a code block, and the log has none.
    expect(shown(live(10, '    # Title\n\n'))).toBe('# Title')
  })
  it('a record can have its time a little before the first line', () => {
    expect(shown(live(10, 'Hello.', true, 10), says(8, 'Hello.'))).toBeNull()
  })
  it('two replies of a turn with the same start: only the common words are hidden', () => {
    const first = says(5, 'Done. First.')
    expect(shown(live(7, 'Done.'), first)).toBeNull()
    expect(shown(live(7, 'Done. Sec'), first)).toBe('Done. Sec')
    expect(shown(live(7, 'Done. Second.'), first, says(8, 'Done. Second.'))).toBeNull()
    expect(shown(live(7, 'Done. Second.', true), first)).toBe('Done. Second.')
  })
  it('an earlier short reply does not hide a longer one, and a final one needs the same text', () => {
    expect(shown(live(7, 'Done. More'), says(5, 'Done.'))).toBe('Done. More')
    expect(shown(live(7, 'Done.', true), says(5, 'Done. First.'))).toBe('Done.')
  })
  it('a reply of an earlier turn does not count', () => {
    expect(shown(live(60, 'Done.', true, 50), says(5, 'Done.'))).toBe('Done.')
  })
  it('a turn that began with a tool includes the text before that', () => {
    expect(shown(live(10, 'I look.', true, 30), says(10, 'I look.'))).toBeNull()
  })
  it('only the words of the agent count', () => {
    expect(shown(live(10, 'Hello.'), { key: '1:0', ts: at(10), kind: 'user', text: 'Hello.' })).toBe('Hello.')
  })
  it('a reply of a branch that was left does not count', () => {
    const again: ChatItem = { key: '2000:0', ts: at(6), kind: 'user', text: 'Again', leaves: 1000 }
    expect(shown(live(7, 'Done.', true), says(5, 'Done.'), again)).toBe('Done.')
  })
  it('is empty when its record can be on an older page', () => {
    expect(previewOf(live(10, 'Hello.', true), page([says(20, 'Next')], 500))).toBeNull()
    expect(previewOf(live(10, 'Hello.', true), page([], 500))).toBeNull()
    expect(previewOf(live(10, 'Hello.', true), page([says(2, 'Before')], 500))).not.toBeNull()
  })
  it('is empty with no turn, no text and no page', () => {
    expect(shown(null)).toBeNull()
    expect(shown({ turn: 'A', startedAt: at(0), tools: [] })).toBeNull()
    expect(previewOf(live(1, 'a'), null)).toBeNull()
  })
})
