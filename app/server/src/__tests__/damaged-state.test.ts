import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import WebSocket from 'ws'

let home: string
let port: number
let child: ChildProcess
let output = ''

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'yaco-damaged-'))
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

async function startUntil(text: string): Promise<void> {
  output = ''
  child = spawn(process.execPath, ['--conditions=development', '--import', 'tsx', 'src/index.ts'], {
    cwd: resolve(import.meta.dirname, '../..'),
    env: { ...process.env, TMUX: undefined, TMUX_TMPDIR: home, HOME: home, YACO_HOME: home, WORKFLOW_PORT: String(port), YACO_LISTEN_ADDRESS: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout!.on('data', (chunk) => { output += chunk })
  child.stderr!.on('data', (chunk) => { output += chunk })
  await vi.waitFor(() => expect(output).toContain(text), { timeout: 20_000 })
}

const get = (path: string) => fetch(`http://127.0.0.1:${port}/api/${path}`)

it('runs with a registry that it cannot read, and watches the projects of the repaired one', async () => {
  const project = join(home, 'demo')
  await mkdir(project)
  await writeFile(join(home, 'projects.json'), '[{"id":')
  await startUntil('cannot read projects.json')
  const signals: string[] = []
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/notifications`)
  ws.on('message', (data) => signals.push(String(data)))
  await new Promise((resolveOpen) => ws.once('open', resolveOpen))
  await vi.waitFor(() => expect(output).toContain('[attention]'), { timeout: 5_000 }) // The watchers run.
  await writeFile(join(home, 'projects.json'), JSON.stringify([{ id: 'demo', path: project }]))
  await vi.waitFor(async () => {
    await writeFile(join(project, 'new.txt'), String(Date.now()))
    expect(signals.some((signal) => signal.includes('filetree') && signal.includes('demo'))).toBe(true)
  }, { timeout: 8_000, interval: 300 })
  ws.close()
}, 40_000)

it('runs with an event log that it cannot read', async () => {
  const log = join(home, 'projects', 'demo', 'events.jsonl')
  await mkdir(log, { recursive: true })
  await writeFile(join(home, 'projects.json'), JSON.stringify([{ id: 'demo', path: home }]))
  await startUntil('[attention]')
  expect((await get('projects')).status).toBe(200)
  expect(child.exitCode).toBeNull()
}, 30_000)
