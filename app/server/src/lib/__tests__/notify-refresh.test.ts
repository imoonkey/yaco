import { afterEach, expect, it } from 'vitest'
import { addSSEClient, emitRefresh, removeSSEClient } from '../notify'

const old: string[][] = []
const scoped: string[][] = []
const oldPage = (...event: string[]): void => { old.push(event) }
const scopedPage = (...event: string[]): void => { scoped.push(event) }
afterEach(() => { removeSSEClient(oldPage); removeSSEClient(scopedPage) })

it('a page that does not ask for scopes gets the channel only, and each page gets one event', () => {
  addSSEClient(oldPage)
  addSSEClient(scopedPage, true)
  emitRefresh('git', [{ project: 'a' }])
  emitRefresh('sessions')
  expect(old).toEqual([['refresh', 'git'], ['refresh', 'sessions']])
  expect(scoped).toEqual([
    ['refresh:scoped', JSON.stringify({ channel: 'git', scopes: [{ project: 'a' }] })],
    ['refresh', 'sessions'],
  ])
})
