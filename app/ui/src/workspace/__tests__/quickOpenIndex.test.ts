import { afterEach, expect, it, vi } from 'vitest'
import { fetchIndex, getCached } from '../quickOpenIndex'

afterEach(() => { vi.unstubAllGlobals() })

it('keeps the indexes that were fetched last, not those of all worktrees', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json([])))
  await fetchIndex('p', false)
  for (let i = 0; i < 20; i++) {
    await fetchIndex('p', false, undefined, `/w${i}`)
    await fetchIndex('p', false)
  }
  expect(getCached('p', false)).toEqual([])
  expect(getCached('p', false, '/w19')).toEqual([])
  expect(getCached('p', false, '/w0')).toBeNull()
})
