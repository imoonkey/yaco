import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

vi.mock('../../lib/constants', async (original) => {
  const actual = await original<typeof import('../../lib/constants')>()
  return {
    ...actual,
    get YACO_PATH() { return stubScript },
  }
})

vi.mock('../../lib/ssh-auth', () => ({
  buildChildProcessEnv: () => ({ PATH: process.env.PATH ?? '' }),
}))

let stubScript = ''
let stubLog = ''

const { accountsRoutes } = await import('../accounts')

function writeStub(envelope: object, exitCode: number, channel: 'stdout' | 'stderr'): void {
  const body = JSON.stringify(envelope).replace(/'/g, `'\\''`)
  const redirect = channel === 'stdout' ? '' : '1>&2'
  writeFileSync(stubScript, `#!/usr/bin/env bash
printf '%s\\n' '${body}' ${redirect}
echo "$@" >> '${stubLog}'
exit ${exitCode}
`)
  chmodSync(stubScript, 0o755)
}

const argv = () => readFileSync(stubLog, 'utf-8').trim()

beforeEach(() => {
  const stubDir = mkdtempSync(join(tmpdir(), 'yaco-accounts-route-stub-'))
  stubScript = join(stubDir, 'yaco')
  stubLog = join(stubDir, 'argv.log')
  writeFileSync(stubLog, '')
})

afterEach(() => {
  rmSync(join(stubScript, '..'), { recursive: true, force: true })
})

const post = (path: string, body: unknown) =>
  accountsRoutes.request(path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })

describe('GET /', () => {
  it('returns the account list', async () => {
    const data = [{ provider: 'claude', live: { email: 'a@x', profile: 'me' }, accounts: [{ name: 'me', active: true }] }]
    writeStub({ ok: true, data }, 0, 'stdout')
    const res = await accountsRoutes.request('/')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(data)
    expect(argv()).toBe('agent account list --json')
  })

  it('returns 500 on a malformed payload', async () => {
    writeStub({ ok: true, data: [{ provider: 'claude', accounts: [{ name: 'me' }] }] }, 0, 'stdout')
    expect((await accountsRoutes.request('/')).status).toBe(500)
    writeStub({ ok: true, data: [{ provider: 'claude', live: [], accounts: [] }] }, 0, 'stdout')
    expect((await accountsRoutes.request('/')).status).toBe(500)
  })
})

describe('POST /use and /save', () => {
  it('runs use with the validated provider and name', async () => {
    const data = { provider: 'claude', active: 'yemin', previous: 'me', changed: true, notice: 'n' }
    writeStub({ ok: true, data }, 0, 'stdout')
    const res = await post('/use', { provider: 'claude', name: 'yemin' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(data)
    expect(argv()).toBe('agent account use claude yemin --json')
  })

  it('accepts a JSON media type with parameters and any case', async () => {
    writeStub({ ok: true, data: { provider: 'codex', name: 'work@x.com' } }, 0, 'stdout')
    const res = await accountsRoutes.request('/save', { method: 'POST', body: JSON.stringify({ provider: 'codex' }), headers: { 'content-type': 'Application/JSON; charset=utf-8' } })
    expect(res.status).toBe(200)
  })

  it('runs save without a name', async () => {
    writeStub({ ok: true, data: { provider: 'codex', name: 'work@x.com' } }, 0, 'stdout')
    expect((await post('/save', { provider: 'codex', name: 'ignored' })).status).toBe(200)
    expect(argv()).toBe('agent account save codex --json')
  })

  it('runs use with an email name, and accepts the full name for a prefix', async () => {
    const data = { provider: 'claude', active: 'yemin.x+1@example.com~1a2b', changed: true }
    writeStub({ ok: true, data }, 0, 'stdout')
    expect((await post('/use', { provider: 'claude', name: 'yemin.x+1@example.com~1a2b' })).status).toBe(200)
    expect((await post('/use', { provider: 'claude', name: 'yem' })).status).toBe(200)
    expect(argv()).toBe('agent account use claude yemin.x+1@example.com~1a2b --json\nagent account use claude yem --json')
  })

  it('rejects invalid input without running the CLI', async () => {
    writeStub({ ok: true, data: {} }, 0, 'stdout')
    for (const body of [{ provider: 'claude' }, { provider: 'claude', name: '--json' }, { provider: 'claude', name: '../x' }, { provider: '../x', name: 'a' }, 'x']) {
      expect((await post('/use', body)).status).toBe(400)
    }
    const bad = await accountsRoutes.request('/use', { method: 'POST', body: '{not json', headers: { 'content-type': 'application/json' } })
    expect(bad.status).toBe(400)
    // A cross-site "simple" POST (no JSON media type) never reaches the CLI.
    const simple = await accountsRoutes.request('/use', { method: 'POST', body: JSON.stringify({ provider: 'claude', name: 'me' }), headers: { 'content-type': 'text/plain' } })
    expect(simple.status).toBe(415)
    const suffixed = await accountsRoutes.request('/use', { method: 'POST', body: JSON.stringify({ provider: 'claude', name: 'me' }), headers: { 'content-type': 'application/jsonx' } })
    expect(suffixed.status).toBe(415)
    expect(argv()).toBe('')
  })

  it('rejects a success payload that does not confirm the requested switch', async () => {
    writeStub({ ok: true, data: { provider: 'claude', active: 'someone-else', changed: true } }, 0, 'stdout')
    expect((await post('/use', { provider: 'claude', name: 'me' })).status).toBe(500)
    writeStub({ ok: true, data: { provider: 'claude' } }, 0, 'stdout')
    expect((await post('/save', { provider: 'claude' })).status).toBe(500)
  })

  it.each([
    ['CONFLICT', 409],
    ['LOCK', 409],
    ['NOT_FOUND', 404],
    ['ENV', 500],
  ])('maps CLI %s to HTTP %i and keeps the code', async (code, status) => {
    writeStub({ ok: false, error: { code, message: 'nope' } }, 1, 'stderr')
    const res = await post('/use', { provider: 'claude', name: 'me' })
    expect(res.status).toBe(status)
    expect(await res.json()).toEqual({ error: 'nope', code })
  })
})
