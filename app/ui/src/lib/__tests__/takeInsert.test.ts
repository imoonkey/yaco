import { expect, it } from 'vitest'
import { newInsertKey, takeInsert } from '../takeInsert'

it('gives out each request one time, also an older one after a newer one', () => {
  const [first, second] = [newInsertKey(), newInsertKey()]
  expect([takeInsert(second), takeInsert(first), takeInsert(first), takeInsert(second), takeInsert(undefined)]).toEqual([true, true, false, false, false])
})
