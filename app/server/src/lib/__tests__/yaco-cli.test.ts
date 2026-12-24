import { expect, it } from 'vitest'
import { spawnOutput } from '../yaco-cli'

it('keeps a character whose bytes arrive in two chunks', async () => {
  const script = `const b = Buffer.from('中'); process.stdout.write(b.subarray(0, 1)); setTimeout(() => process.stdout.write(b.subarray(1)), 100)`
  expect(await spawnOutput(process.execPath, ['-e', script], 10_000)).toBe('中')
})
