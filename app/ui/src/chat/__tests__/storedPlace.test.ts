// @vitest-environment jsdom
import { beforeEach, expect, it } from 'vitest'
import { movePlaces, placeIn, storedPlace, storePlace } from '../storedPlace'
import type { Transcript } from '../transcript'

const place = { epoch: 1, frozen: { end: 90, sent: [{ id: 1, text: 'secret' }] as never, preview: null }, openRows: new Set(['group 20:0']), key: '20:0', top: -12 }
const page = (start: number, more: Partial<Transcript> = {}): Transcript => ({
  epoch: 7, logId: 'l', start, end: 200, context: {}, items: [10, 20, 100].filter(at => at >= start).map(at => ({ key: `${at}:0`, ts: null, kind: 'assistant', text: 'x' })), ...more,
}) as Transcript
beforeEach(() => sessionStorage.clear())

it('comes back in a new page, with what came later behind the arrow, and stores no text', () => {
  storePlace('a', 'l', place)
  expect(JSON.stringify({ ...sessionStorage })).not.toContain('secret')
  expect(placeIn(page(0), storedPlace('a')!)).toEqual({ ...place, epoch: 7, frozen: { end: 90, sent: [], preview: null, working: new Set() } })
})
it('waits for the older page that has it', () => {
  storePlace('a', 'l', place)
  expect(placeIn(page(50), storedPlace('a')!)).toBe('wait')
})
it('is the block that has it now, when more of the log is read', () => {
  storePlace('a', 'l', place)
  const tool = (at: number) => ({ key: `${at}:0`, ts: null, kind: 'tool', callId: `${at}`, action: 'run', name: 'Bash' })
  expect(placeIn(page(0, { items: [tool(10), tool(20)] as never }), storedPlace('a')!)).toMatchObject({ key: '10:0' })
})
it('is not the line of a turn, which stands above its place in the log', () => {
  storePlace('a', 'l', place)
  const items = [{ key: '10:0', ts: null, kind: 'tool', callId: 'c', action: 'run', name: 'Bash' }, { key: '15:0', ts: null, kind: 'turn_end', durationMs: 60_000 }]
  expect(placeIn(page(0, { items: items as never }), storedPlace('a')!)).toMatchObject({ key: '10:0' })
})
it('is no place in another log, or in one with nothing left there', () => {
  storePlace('a', 'l', place)
  expect(placeIn(page(0, { logId: 'other' }), storedPlace('a')!)).toBeNull()
  expect(placeIn(page(0, { items: [] }), storedPlace('a')!)).toBeNull()
})
it('goes when the user is at the end', () => {
  storePlace('a', 'l', place)
  storePlace('a', 'l', null)
  expect(storedPlace('a')).toBeNull()
})
it('is the block with its own key, when one record has several', () => {
  storePlace('a', 'l', place)
  const items = [{ key: '20:0', ts: null, kind: 'assistant', text: 'x' }, { key: '20:1', ts: null, kind: 'tool', callId: 'c', action: 'run', name: 'Bash' }]
  expect(placeIn(page(0, { items: items as never }), storedPlace('a')!)).toMatchObject({ key: '20:0' })
})
it('is the line of a folded turn, or a row of an open one', () => {
  const items = [['user', 10], ['assistant', 20], ['tool', 30], ['assistant', 40], ['user', 50]].map(([kind, at]) => ({ key: `${at}:0`, ts: null, kind, text: 'x', callId: `${at}`, action: 'run', name: 'Bash' }))
    .map(({ callId, ...item }) => (item.kind === 'tool' ? { ...item, callId } : item))
  const found = (key: string, openRows: string[]) => {
    storePlace('a', 'l', { ...place, key, openRows: new Set(openRows) })
    return placeIn(page(0, { items: items as never }), storedPlace('a')!)
  }
  expect(found('40:0 fold', [])).toMatchObject({ key: '40:0 fold' })
  expect(found('30:0', ['fold 50:0'])).toMatchObject({ key: '30:0' })
})
it('of a live text is its record in an opened turn, or none when it is not there yet', () => {
  const live = { ...place, key: 'live', openRows: new Set<string>() }
  storePlace('a', 'l', live)
  const items = [['user', 10], ['assistant', 90], ['tool', 100], ['assistant', 110], ['user', 120]].map(([kind, at]) => ({ key: `${at}:0`, ts: null, kind, text: 'x', ...(kind === 'tool' && { callId: 'c', action: 'run', name: 'Bash' }) }))
  expect(placeIn(page(0, { items: items as never }), storedPlace('a')!)).toMatchObject({ key: '90:0', top: -12, frozen: { end: 200 }, openRows: new Set(['fold 120:0']) })
  expect(placeIn(page(0, { items: items.slice(0, 1) as never }), storedPlace('a')!)).toBeNull()
  expect(placeIn(page(95), storedPlace('a')!)).toBe('wait')
})
it('keeps which agents ran, so that the same turns are folded', () => {
  storePlace('a', 'l', { ...place, frozen: { ...place.frozen, working: new Set(['s']) } })
  expect(placeIn(page(0), storedPlace('a')!)).toMatchObject({ frozen: { working: new Set(['s']) } })
  storePlace('a', 'l', place)
  expect(placeIn(page(0), storedPlace('a')!)).toMatchObject({ frozen: { working: new Set() } })
})
it('follows a rename, also when two names change places', () => {
  storePlace('a', 'la', place)
  storePlace('b', 'lb', place)
  movePlaces(new Map([['a', 'b'], ['b', 'a']]))
  expect([storedPlace('a')!.logId, storedPlace('b')!.logId]).toEqual(['lb', 'la'])
})
