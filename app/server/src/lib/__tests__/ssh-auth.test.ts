import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { platform } = vi.hoisted(() => ({ platform: vi.fn(() => 'darwin') }))
vi.mock('os', async (orig) => ({ ...await orig<typeof import('os')>(), platform }))

let dir: string
let buildChildProcessEnv: typeof import('../ssh-auth').buildChildProcessEnv

/** A command that notes its call and then runs `body`. */
const command = (name: string, body: string) => {
  writeFileSync(join(dir, name), `#!/bin/sh\necho "${name} $* $SSH_AUTH_SOCK" >> '${dir}/calls'\n${body}\n`)
  chmodSync(join(dir, name), 0o755)
}
const calls = () => existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf-8').trim().split('\n') : []
/** The answer of `ssh-add -l` for each socket: 0 has keys, 1 is empty, else there is no agent. */
const agents = (byName: Record<string, string>, load = 'exit 0') => command('ssh-add',
  `if [ "$1" != -l ]; then ${load}; fi\ncase "$SSH_AUTH_SOCK" in\n${Object.entries(byName).map(([k, v]) => `${k}) ${v};;`).join('\n')}\n*) exit 2;; esac`)

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ssh-auth-'))
  vi.stubEnv('PATH', `${dir}:${process.env.PATH}`)
  vi.stubEnv('SSH_AUTH_SOCK', '/stale')
  command('pgrep', 'echo 41; echo 42')
  command('lsof', `echo 'COMMAND PID NAME'; echo 'ssh-agent 41 /dead'; echo 'ssh-agent 42 /live'; exit 1`)
  platform.mockReturnValue('darwin')
  vi.resetModules()
  buildChildProcessEnv = (await import('../ssh-auth')).buildChildProcessEnv
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

it('strips npm_config_* vars leaked by `npm run`', async () => {
  platform.mockReturnValue('linux')
  vi.stubEnv('npm_config_prefix', '/some/prefix')
  vi.stubEnv('npm_lifecycle_event', 'dev')
  const env = await buildChildProcessEnv()
  expect(env.npm_config_prefix).toBeUndefined()
  expect(env.npm_lifecycle_event).toBeUndefined()
})

it('starts no process on Linux, where nothing can be repaired', async () => {
  platform.mockReturnValue('linux')
  expect((await buildChildProcessEnv()).SSH_AUTH_SOCK).toBe('/stale')
  expect(calls()).toEqual([])
})

it('keeps a socket that works, and looks at it one time a minute', async () => {
  agents({ '/stale': 'exit 0' })
  const envs = await Promise.all([buildChildProcessEnv(), buildChildProcessEnv()])
  expect(envs.map(env => env.SSH_AUTH_SOCK)).toEqual(['/stale', '/stale'])
  await buildChildProcessEnv()
  expect(calls()).toEqual(['ssh-add -l /stale'])
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 })
  await buildChildProcessEnv()
  expect(calls()).toHaveLength(2)
})

it('replaces a stale socket with that of a live ssh-agent', async () => {
  agents({ '/live': 'exit 0' })
  expect((await buildChildProcessEnv()).SSH_AUTH_SOCK).toBe('/live')
  expect(process.env.SSH_AUTH_SOCK).toBe('/live')
})

it('loads the identities of the Apple keychain into an empty agent, and does not wait for it', async () => {
  agents({ '/live': 'exit 1' }, 'exec sleep 10')
  const start = Date.now()
  expect((await buildChildProcessEnv()).SSH_AUTH_SOCK).toBe('/live')
  expect(Date.now() - start).toBeLessThan(9_000)
  await vi.waitFor(() => expect(calls()).toContain('ssh-add --apple-load-keychain /live'))
})

it('an agent that hangs does not stop the server, and another one takes its place', async () => {
  agents({ '/stale': 'exec sleep 6', '/live': 'exit 0' })
  let ticks = 0
  const timer = setInterval(() => { ticks++ }, 50)
  const env = await buildChildProcessEnv()
  clearInterval(timer)
  expect(env.SSH_AUTH_SOCK).toBe('/live')
  expect(ticks).toBeGreaterThan(10)
}, 5_000)

it.each(['pgrep', 'lsof'])('without an answer of %s the socket stays', async (name) => {
  agents({})
  command(name, 'exec sleep 6')
  expect((await buildChildProcessEnv()).SSH_AUTH_SOCK).toBe('/stale')
}, 5_000)
