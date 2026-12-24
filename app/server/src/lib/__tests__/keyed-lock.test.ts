import { expect, it } from 'vitest'
import { withKeyedLock } from '../keyed-lock'

it('runs the calls of one key in order, also after a failure, and other keys beside them', async () => {
  const log: string[] = []
  let open!: () => void
  const gate = new Promise<void>((resolve) => { open = resolve })
  const first = withKeyedLock('a', async () => { await gate; log.push('a1'); throw new Error('a1 failed') })
  const second = withKeyedLock('a', async () => { log.push('a2'); return 'a2' })
  await withKeyedLock('b', async () => { log.push('b') })
  open()
  await expect(first).rejects.toThrow('a1 failed')
  expect(await second).toBe('a2')
  expect(log).toEqual(['b', 'a1', 'a2'])
})
