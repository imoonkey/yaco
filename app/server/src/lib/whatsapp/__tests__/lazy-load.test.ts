import { describe, it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { installCommand, WHATSAPP_MISSING_DEPENDENCY } from '../load'

const execFileAsync = promisify(execFile)

const SERVER_ROOT = fileURLToPath(new URL('../../../..', import.meta.url))

/** Runs a probe in a fresh process against a throwaway YACO_HOME — where no
 *  channel is switched on, since an absent enabled.json reads as all-off. */
async function runProbe(
  name: string,
  { args = [], env = {} }: { args?: string[]; env?: Record<string, string> } = {},
): Promise<{ stdout: string; stderr: string }> {
  const home = await mkdtemp(join(tmpdir(), 'whatsapp-lazy-'))
  try {
    return await execFileAsync(
      process.execPath,
      // --conditions=development matches the server's real boot (`npm start`):
      // workspace deps resolve to src/, not a dist/ that CI never builds.
      ['--conditions', 'development', '--import', 'tsx', fileURLToPath(new URL(`./${name}`, import.meta.url)), ...args],
      { cwd: SERVER_ROOT, env: { ...process.env, YACO_HOME: home, ...env }, timeout: 90_000 },
    )
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

/** Probes report one JSON object on the last stdout line. */
function probeResult<T>(stdout: string): T {
  return JSON.parse(stdout.trim().split('\n').at(-1) as string) as T
}

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

describe.concurrent('whatsapp-web.js is loaded lazily', () => {
  it('is not asked for when the channel is off, and is on demand', async () => {
    const port = await freePort()
    const { stdout } = await runProbe('boot-probe.ts', { env: { WORKFLOW_PORT: String(port) } })
    expect(probeResult(stdout)).toEqual({ afterBoot: 0, afterLoad: 1 })
  }, 120_000)

  it('reports the install command, and no error, when the package is absent', async () => {
    const { stdout, stderr } = await runProbe('missing-dep-probe.ts')
    const probe = probeResult<{
      login: { phase: string; error?: string; ready: boolean }
      initialized: boolean
      asked: number
      savedLogin: string
    }>(stdout)

    expect(probe.asked).toBe(1)
    expect(probe.savedLogin).toBe('keep')
    expect(probe.login.phase).toBe('failed')
    expect(probe.login.ready).toBe(false)
    expect(probe.initialized).toBe(false)
    expect(probe.login.error).toBe(WHATSAPP_MISSING_DEPENDENCY)
    expect(stdout).toContain(`[whatsapp] ${WHATSAPP_MISSING_DEPENDENCY}`)
    expect(stderr).not.toContain('whatsapp')
  }, 60_000)

  it('names the command for the way in which the app was installed', () => {
    expect(installCommand('/usr/lib/node_modules/yaco-app/'))
      .toBe('npm install -g --allow-scripts=puppeteer whatsapp-web.js@1')
    expect(installCommand('/src/yaco/app/server/')).toBe(
      "npm install --prefix '/src/yaco/app' --no-save --install-strategy=shallow whatsapp-web.js@1"
      + " && npx --prefix '/src/yaco/app/node_modules/whatsapp-web.js' puppeteer browsers install chrome",
    )
    expect(installCommand("/it's $me/app/server/")).toContain(`--prefix '/it'\\''s $me/app' `)
  })
})

interface LifecycleResult {
  constructed: number
  initialized: number
  destroyed: number
  log: string[]
  sessionDirAtStart: boolean[]
  sessionDirExists: boolean
  tofuBound: string | null
  login: { phase: string; ready: boolean }
  isInitialized: boolean
}

const lifecycle = async (mode: string): Promise<LifecycleResult> =>
  probeResult<LifecycleResult>((await runProbe('lifecycle-probe.ts', { args: [mode] })).stdout)

describe.concurrent('a stop wins against the start it races', () => {
  // The load is the one window where a start is running but `client` is not yet
  // published, so a stop arriving in it has nothing to destroy.
  it.each(['shutdown', 'logout'])('%s during the load leaves no browser behind', async (stop) => {
    const probe = await lifecycle(`${stop}-during-load`)

    expect(probe.constructed).toBe(0)
    expect(probe.initialized).toBe(0)
    expect(probe.isInitialized).toBe(false)
    expect(probe.login).toMatchObject({ phase: 'idle', ready: false })
  }, 60_000)

  it.each(['launch', 'failed-launch'])('a stop during a %s closes the browser that comes after it', async (launch) => {
    const probe = await lifecycle(`shutdown-during-${launch}`)

    expect(probe.log).toContain('launched')
    expect(probe.log).toContain('browser closed')
    expect(probe.login).toMatchObject({ phase: 'idle', ready: false })
  }, 60_000)

  it('ignores a torn-down client that keeps emitting', async () => {
    const probe = await lifecycle('ghost-event')

    // destroy() is asynchronous, so a `ready` fired during and after it must not
    // resurrect a channel the user switched off.
    expect(probe.login).toMatchObject({ phase: 'idle', ready: false })
    expect(probe.isInitialized).toBe(false)
  }, 60_000)

  it.each(['shutdown', 'logout'])(
    'restarts after a %s finishes releasing, not before',
    async (stop) => {
      const probe = await lifecycle(`restart-during-${stop}`)

      // The restart owns the channel; the stop unwinding behind it writes nothing.
      expect(probe.isInitialized).toBe(true)
      expect(probe.login.phase).toBe('awaiting-qr')
      expect(probe.constructed).toBe(2)
      expect(probe.initialized).toBe(2)
      // Ownership flips at once, but the replacement reuses the previous
      // session's browser profile directory, so it must wait for the release.
      expect(probe.log).toEqual(['construct#1', 'destroy#1:start', 'destroy#1:end', 'construct#2'])
    },
    60_000,
  )

  it('never lets logout delete the session directory of the session that replaced it', async () => {
    const probe = await lifecycle('restart-during-logout')

    // The replacement opened the profile only after logout had already wiped
    // it — the inverse ordering is what would delete a live profile.
    expect(probe.sessionDirAtStart).toEqual([true, false])
  }, 60_000)

  it('does not carry the previous session readiness over to its replacement', async () => {
    const probe = await lifecycle('stale-readiness')

    // The replacement has not emitted `ready`, so a message reaching it must be
    // ignored — not TOFU-bound and not answered on a half-built session.
    expect(probe.login).toMatchObject({ phase: 'awaiting-qr', ready: false })
    expect(probe.log).not.toContain('replied')
    expect(probe.tofuBound).toBeNull()
  }, 60_000)
})

describe('a start that fails', () => {
  it('closes its browser, and the next start works', async () => {
    const probe = await lifecycle('failed-initialize')

    expect(probe.log).toEqual([
      'construct#1', 'destroy#1:start', 'destroy#1:end', 'phase:failed initialized:false', 'construct#2',
    ])
    expect(probe.isInitialized).toBe(true)
    expect(probe.login.phase).toBe('awaiting-qr')
  }, 60_000)
})

describe.concurrent('a lost connection', () => {
  it('is made again, also after a try that fails', async () => {
    const probe = await lifecycle('reconnect')
    expect(probe.constructed).toBe(3)
    expect(probe.isInitialized).toBe(true)
  }, 60_000)

  it.each(['logged-out-by-phone', 'unpaired-by-phone', 'stop-before-reconnect'])('is not made again: %s', async (mode) => {
    expect((await lifecycle(mode)).constructed).toBe(1)
  }, 60_000)
})
