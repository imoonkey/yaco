// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useSteadyLoad } from '../useSteadyLoad'

it('keeps an answer on its way through signals, asks once more after it, and drops it for another key', async () => {
  const ends: Array<() => void> = []
  const answers: string[] = []
  const view = renderHook(({ id, signal }) => useSteadyLoad(id, async isCurrent => {
    await new Promise<void>(end => { ends.push(end) })
    if (isCurrent()) answers.push(`${id}${signal}`)
  }, null, signal), { initialProps: { id: 'a', signal: 0 } })
  const finish = (n: number) => act(async () => ends[n]())

  for (const signal of [1, 2, 3]) view.rerender({ id: 'a', signal })
  expect(ends).toHaveLength(1)
  await finish(0)
  expect(answers).toEqual(['a0'])
  expect(ends).toHaveLength(2)

  view.rerender({ id: 'b', signal: 3 })
  expect(ends).toHaveLength(3)
  await finish(1)
  await finish(2)
  expect(answers).toEqual(['a0', 'b3'])
  expect(ends).toHaveLength(3)
})
