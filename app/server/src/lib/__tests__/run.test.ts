import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn }))

it('finds lsof in /usr/sbin, which is not in the PATH of the macOS service', async () => {
  const stream = () => Object.assign(new EventEmitter(), { setEncoding: vi.fn(), end: vi.fn() })
  const child = Object.assign(new EventEmitter(), { stdout: stream(), stderr: stream(), stdin: stream() })
  spawn.mockReturnValue(child)
  vi.stubEnv('PATH', '/usr/bin:/bin')
  const { lsof } = await import('../run')
  const result = lsof(['-p', '1'])
  child.emit('close', 0)
  expect((await result).status).toBe(0)
  expect(spawn.mock.calls[0][2].env.PATH.split(':')).toEqual(['/usr/bin', '/bin', '/usr/sbin'])
  vi.unstubAllEnvs()
})
