import { afterEach, expect, it, vi } from 'vitest'
import { fetchIndex, getCached } from '../quickOpenIndex'

afterEach(() => { vi.unstubAllGlobals() })

it('keeps the indexes that were fetched last, not those of all worktrees', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json([])))
  const fetchWorktree = (i: number) => fetchIndex('p', false, undefined, `/w${i}`)
  for (let i = 0; i < 10; i++) await fetchWorktree(i)
  await fetchWorktree(0)
  await fetchWorktree(10)
  expect(getCached('p', false, '/w0')).toEqual([])
  expect(getCached('p', false, '/w10')).toEqual([])
  expect(getCached('p', false, '/w1')).toBeNull()
})
