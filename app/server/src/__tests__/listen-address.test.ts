import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let home: string
let port: number
let child: ChildProcess
let output: string

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'yaco-listen-test-'))
  port = await new Promise((resolvePort) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number }
      probe.close(() => resolvePort(port))
    })
  })
})

afterEach(async () => {
  if (child.exitCode === null) {
    child.kill('SIGKILL')
    await new Promise((resolveExit) => child.once('exit', resolveExit))
  }
  await rm(home, { recursive: true, force: true, maxRetries: 5 }) // A child of the server can still write there.
})

function start(address: string): void {
  output = ''
  child = spawn(process.execPath, ['--conditions=development', '--import', 'tsx', 'src/index.ts'], {
    cwd: resolve(import.meta.dirname, '../..'),
    env: { ...process.env, TMUX: undefined, TMUX_TMPDIR: home, YACO_HOME: home, WORKFLOW_PORT: String(port), YACO_LISTEN_ADDRESS: address },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout!.on('data', (chunk) => { output += chunk })
  child.stderr!.on('data', (chunk) => { output += chunk })
}

it('listens only on the address of YACO_LISTEN_ADDRESS', async () => {
  start('127.0.0.1')
  await vi.waitFor(() => expect(output).toContain(`YACO server running on http://127.0.0.1:${port}`), { timeout: 20_000 })
  expect((await fetch(`http://127.0.0.1:${port}/api/health`)).ok).toBe(true)
  expect((await fetch(`http://localhost:${port}/api/health`)).ok).toBe(true)
  await expect(fetch(`http://[::1]:${port}/api/health`)).rejects.toThrow()
}, 30_000)

it.each([
  ['203.0.113.7', 'is not an address of this computer'],
  ['127.0.0.1:3001', 'is not an IP address'],
  ['localhost', 'is not an IP address'],
])('ends with a clear error for %s', async (address, text) => {
  start(address)
  expect(await new Promise((resolveExit) => child.once('exit', resolveExit))).toBe(1)
  expect(output).toContain(`YACO_LISTEN_ADDRESS=${address} ${text}`)
}, 30_000)
