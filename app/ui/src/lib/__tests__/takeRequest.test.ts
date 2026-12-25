import { expect, it } from 'vitest'
import { newRequestKey, takeRequest } from '../takeRequest'

it('gives out each request one time, also an older one after a newer one', () => {
  const [first, second] = [newRequestKey(), newRequestKey()]
  expect([takeRequest(second), takeRequest(first), takeRequest(first), takeRequest(second), takeRequest(undefined)]).toEqual([true, true, false, false, false])
})
