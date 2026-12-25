import { describe, expect, it } from 'vitest'
import { holdPlaces, placeSessions, type PlacedRow, type SessionWait } from '../sessionGroups'
import type { AgentSession } from '../../types'

const make = (name: string, over: Partial<AgentSession> = {}): AgentSession =>
  ({ name, provider: 'claude', status: 'idle', project: 'p', summary: '', createdAt: `at-${name}`, ...over })
const place = (sessions: AgentSession[], waits: Record<string, SessionWait> = {}, pins: string[] = []) =>
  placeSessions(sessions, name => pins.includes(name), name => waits[name])
const shape = (rows: PlacedRow[]) => rows.map(row => `${row.late ? 'late' : row.group}: ${row.session.name}${row.gone ? ' (gone)' : ''}`)

describe('placeSessions', () => {
  it('orders the groups, and the waiting sessions by the oldest wait', () => {
    expect(shape(place([
      make('quiet'), make('works', { status: 'processing' }), make('new-block', { status: 'blocked' }),
      make('old-block', { status: 'blocked' }), make('done'), make('pin', { status: 'blocked' }),
    ], {
      'new-block': { kind: 'needs-you', since: 20 }, 'old-block': { kind: 'needs-you', since: 10 },
      done: { kind: 'ready', since: 1 }, pin: { kind: 'needs-you', since: 0 },
    }, ['pin']))).toEqual([
      'Pinned: pin', 'Needs you: old-block', 'Needs you: new-block', 'Your turn: done', 'Working: works', 'Quiet: quiet',
    ])
  })

  it('puts a subtree in the group of its most urgent member', () => {
    expect(shape(place([make('lead'), make('worker', { status: 'blocked', parentSession: 'lead' })], { worker: { kind: 'needs-you', since: 1 } })))
      .toEqual(['Needs you: lead', 'Needs you: worker'])
    expect(shape(place([make('lead'), make('worker', { status: 'processing', parentSession: 'lead' })])))
      .toEqual(['Working: lead', 'Working: worker'])
  })

  it('leaves a request that the parent has with the working ones', () => {
    expect(shape(place([make('lead'), make('worker', { status: 'blocked', parentSession: 'lead' })], { worker: { kind: 'with-parent', since: 0 } })))
      .toEqual(['Working: lead', 'Working: worker'])
  })

  it('gives a second line only to what is for the user', () => {
    const lines = (over: Partial<AgentSession>, wait?: SessionWait['kind']) =>
      place([make('s', { summary: 'Do the work', worktree: 'other', ...over })], wait ? { s: { kind: wait, since: 1 } } : {})[0].lines
    expect(lines({})).toBe(1)
    expect(lines({ status: 'processing' })).toBe(1)
    expect(lines({ status: 'idle', notice: 'Seen before.' })).toBe(1)
    expect(lines({ status: 'idle', notice: 'Done.' }, 'ready')).toBe(2)
    expect(lines({ status: 'idle' }, 'ready')).toBe(1)
    expect(lines({ status: 'blocked' }, 'needs-you')).toBe(2)
    expect(lines({ status: 'crashed' })).toBe(2)
    expect(lines({ status: 'blocked', notice: 'a long question '.repeat(5) }, 'needs-you')).toBe(3)
  })

  it('does not ask for the user when the bell does not: a dismissed or delegated question', () => {
    expect(shape(place([make('asks', { status: 'blocked' })]))).toEqual(['Working: asks'])
  })
})

describe('holdPlaces', () => {
  const before = place([make('a', { status: 'processing', summary: 's' }), make('b'), make('c')])

  it('keeps order, group and height when a session begins to wait', () => {
    const now = place([make('a', { status: 'processing', summary: 's' }), make('b'), make('c', { status: 'blocked' })], { c: { kind: 'needs-you', since: 1 } })
    expect(shape(now)[0]).toBe('Needs you: c')
    const held = holdPlaces(before, now)
    expect(shape(held)).toEqual(shape(before))
    expect(held.map(row => row.lines)).toEqual(before.map(row => row.lines))
    expect(held[2].session.status).toBe('blocked')
  })

  it('leaves an empty place for a session that is gone, and puts a new one at the end', () => {
    const held = holdPlaces(before, place([make('new', { status: 'processing' }), make('b'), make('c')]))
    expect(shape(held)).toEqual(['Working: a (gone)', 'Quiet: b', 'Quiet: c', 'late: new'])
    expect(shape(holdPlaces(held, place([make('b'), make('c'), make('new'), make('newer')]))).slice(-2)).toEqual(['late: new', 'late: newer'])
  })

  it('keeps the place of a session with a new name', () => {
    expect(shape(holdPlaces(before, place([make('a', { status: 'processing' }), make('b2', { createdAt: 'at-b' }), make('c')]))))
      .toEqual(['Working: a', 'Quiet: b2', 'Quiet: c'])
  })

  it('gives the place of a renamed session to it, and not to a new one with its old name', () => {
    const now = place([make('a', { status: 'processing' }), make('b2', { createdAt: 'at-b' }), make('b', { createdAt: 'later' }), make('c')])
    expect(shape(holdPlaces(before, now))).toEqual(['Working: a', 'Quiet: b2', 'Quiet: c', 'late: b'])
  })

  it('knows a rename that shows both names for a moment', () => {
    const both = holdPlaces(before, place([make('a', { status: 'processing' }), make('a2', { createdAt: 'at-a' }), make('b'), make('c')]))
    expect(shape(both)).toEqual(shape(before))
    expect(shape(holdPlaces(both, place([make('a2', { createdAt: 'at-a' }), make('b'), make('c')])))).toEqual(['Working: a2', 'Quiet: b', 'Quiet: c'])
  })

  it('shows a second session with the same conversation as a new one', () => {
    const [a, b, c] = ['a', 'b', 'c'].map(name => make(name, { sessionId: `id-${name}` }))
    const again = make('n', { sessionId: 'id-a' })
    expect(shape(holdPlaces(place([a, b, c]), place([a, b, c, again]))).at(-1)).toBe('late: n')
  })

  it('does not grow with sessions that come and go', () => {
    let held = before
    for (let i = 0; i < 40; i++) held = holdPlaces(held, place([make('a'), make('b'), make('c'), make(`w${i}`)]))
    expect(held).toHaveLength(4)
  })
})
