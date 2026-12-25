import { expect, it, vi } from 'vitest'
import { MAX_UNSENT_BYTES, outputWriter } from '../terminal-output'

function setup() {
  const pty = { pause: vi.fn(), resume: vi.fn() }
  const waiting: { bytes: number; sent: () => void }[] = []
  const ws = {
    readyState: 1 as const,
    get bufferedAmount() { return waiting.reduce((sum, { bytes }) => sum + bytes, 0) },
    send: (data: string, sent: () => void) => { waiting.push({ bytes: data.length, sent }) },
  }
  const take = () => waiting.shift()!.sent()
  return { pty, ws, take }
}

it('stops the PTY while a client is behind, and goes on when it has read', () => {
  const { pty, ws, take } = setup()
  const write = outputWriter(pty, ws, () => true)
  const part = 'x'.repeat(MAX_UNSENT_BYTES / 2)
  write(part)
  write(part)
  expect(pty.pause).not.toHaveBeenCalled()
  write(part)
  write(part)
  expect(pty.pause).toHaveBeenCalledTimes(1)
  take()
  take()
  expect(pty.resume).not.toHaveBeenCalled()
  take()
  expect(pty.resume).toHaveBeenCalledTimes(1)
  take()
  expect(pty.resume).toHaveBeenCalledTimes(1)
})

it('leaves the PTY of a client that left alone', () => {
  const { pty, ws, take } = setup()
  let attached = true
  const write = outputWriter(pty, ws, () => attached)
  write('x'.repeat(MAX_UNSENT_BYTES + 1))
  attached = false
  take()
  expect(pty.resume).not.toHaveBeenCalled()
})
