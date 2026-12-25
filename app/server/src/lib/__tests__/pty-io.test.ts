import { pbkdf2 } from 'node:crypto'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import type { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as pty from 'node-pty'
import { claimWindow, releasePty, resizePty, writePty } from '../pty-io'
import { makeSpawnHelperExecutable } from '../spawn-helper'

type OpenPty = pty.IPty & { fd: number; _socket: Socket; destroy(): void }

let dir: string
let opened: OpenPty[]
beforeEach(() => { makeSpawnHelperExecutable(); opened = []; dir = mkdtempSync(join(tmpdir(), 'yaco-pty-io-')) })
afterEach(() => {
  for (const proc of opened) if (!proc._socket.destroyed) { proc.kill('SIGKILL'); proc.destroy() }
  rmSync(dir, { recursive: true, force: true })
})

function open(command: string): OpenPty {
  const proc = pty.spawn('/bin/sh', ['-c', command], { cols: 80, rows: 24 }) as OpenPty
  opened.push(proc)
  return proc
}

/** A terminal that takes raw input. */
async function openRaw(command: string): Promise<OpenPty> {
  const proc = open(`stty raw -echo; echo ready; ${command}`)
  await new Promise<void>(resolve => { proc.onData(data => { if (data.includes('ready')) resolve() }) })
  return proc
}

/** A write on another thread waits behind these. */
function busyWorkers(): void {
  for (let i = 0; i < 8; i++) pbkdf2('a', 'b', 50_000, 64, 'sha512', () => {})
}

const closed = (proc: OpenPty) => new Promise(resolve => proc._socket.once('close', resolve))

/** The input that lands in a file which gets the fd number of the closed terminal. */
async function strayInput({ fd }: OpenPty): Promise<string> {
  const file = join(dir, 'next')
  const fds: number[] = []
  try {
    do {
      for (const open of fds.splice(0)) closeSync(open)
      await new Promise(resolve => setImmediate(resolve))
      do fds.push(openSync(file, 'a')); while (fds.at(-1)! < fd)
    } while (fds.at(-1) !== fd)
    await new Promise(resolve => setTimeout(resolve, 100))
    return readFileSync(file, 'utf-8')
  } finally {
    for (const open of fds) closeSync(open)
  }
}

it('a claim signals the client, and after the close nothing is an error', async () => {
  const proc = await openRaw('trap "echo resized" WINCH; while :; do sleep 0.05; done')
  let output = ''
  proc.onData(data => { output += data })
  claimWindow(proc)
  await vi.waitFor(() => expect(output).toContain('resized'))
  proc.kill('SIGKILL')
  await closed(proc)
  resizePty(proc, 90, 24)
  claimWindow(proc)
})

// The system gives the number of a closed fd to the next file or socket.
it('the last input of a terminal never reaches a file that opens after it', async () => {
  const proc = open('exec cat')
  busyWorkers()
  writePty(proc, 'last input')
  releasePty(proc)
  expect(await strayInput(proc)).toBe('')
})

it('the input of a terminal that ends by itself never reaches a file that opens after it', async () => {
  const proc = await openRaw('exec sleep 0.1')
  const end = closed(proc)
  writePty(proc, 'x'.repeat(200_000))
  const busy = setInterval(busyWorkers, 10)
  try {
    await end
    expect(await strayInput(proc)).toBe('')
  } finally {
    clearInterval(busy)
  }
})

// node-pty 1.1.0 on macOS closes the terminal only when its first process ends, and its next
// spawn takes the number for another PTY.
it.skipIf(process.platform !== 'linux')('a resize after the end of a terminal does not change the terminal that opens after it', async () => {
  const ended = open('sleep 0.1; exec sleep 5 <&- >&- 2>&-')
  await closed(ended)
  let next: OpenPty
  do next = open('sleep 0.2; stty size; exec sleep 5'); while (next.fd < ended.fd)
  expect(next.fd).toBe(ended.fd)
  const size = new Promise(resolve => next.onData(resolve))
  resizePty(ended, 11, 7)
  expect(await size).toContain('24 80')
})

it('does not resize a terminal that has ended', async () => {
  const proc = open('exit 0')
  await closed(proc)
  const resize = vi.spyOn(proc, 'resize')
  resizePty(proc, 11, 7)
  expect(resize).not.toHaveBeenCalled()
})

it('delivers a large input in order, also when the terminal is released before the end of it', async () => {
  const input = Array.from({ length: 30_000 }, (_, i) => `${i} é\n`).join('')
  const file = join(dir, 'taken')
  const proc = await openRaw(`exec cat > '${file}'`)
  writePty(proc, input.slice(0, 200_000))
  writePty(proc, input.slice(200_000))
  releasePty(proc)
  await vi.waitFor(() => expect(proc._socket.destroyed).toBe(true), { timeout: 5000 })
  await vi.waitFor(() => expect(readFileSync(file, 'utf-8') === input).toBe(true))
})

it('the program reads the last input before the release ends it', async () => {
  const file = join(dir, 'taken')
  const proc = await openRaw(`exec cat > '${file}'`)
  await vi.waitFor(() => expect(existsSync(file)).toBe(true))
  writePty(proc, 'last words')
  releasePty(proc)
  await closed(proc)
  await vi.waitFor(() => expect(readFileSync(file, 'utf-8')).toBe('last words'))
})

it('drops the rest of the input when nothing reads it', async () => {
  const proc = await openRaw('exec sleep 30')
  writePty(proc, 'x'.repeat(200_000))
  releasePty(proc)
  expect(proc._socket.destroyed).toBe(false)
  await vi.waitFor(() => expect(proc._socket.destroyed).toBe(true), { timeout: 5000 })
})

it('sends no signal to a terminal that has ended: its pid can belong to another process', async () => {
  const proc = open('exit 0')
  await new Promise<void>(resolve => { proc.onExit(() => resolve()) })
  const kill = vi.spyOn(proc, 'kill')
  releasePty(proc)
  expect(kill).not.toHaveBeenCalled()
})
