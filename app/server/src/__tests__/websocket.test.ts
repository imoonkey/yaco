import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { request } from 'node:http'
import { createConnection, createServer } from 'node:net'
import { chmod, mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'

const SERVER_ROOT = resolve(import.meta.dirname, '../..')
const ALLOWED_ORIGIN = 'http://allowed.test'

const tmux = (...args: string[]) => execFileSync('tmux', args, { encoding: 'utf8' })

let child: ChildProcess
let home: string
let port: number
let stdout = ''
let stderr = ''

async function freePort(): Promise<number> {
  return await new Promise((resolvePort, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address() as { port: number }
      probe.close(() => resolvePort(address.port))
    })
  })
}

async function waitForHealth(): Promise<void> {
  await vi.waitFor(async () => {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`)
    expect(response.ok).toBe(true)
  }, { timeout: 60_000, interval: 100 })
}

async function connect(path: string, origin = ALLOWED_ORIGIN): Promise<WebSocket> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { origin })
  await new Promise<void>((resolveOpen, reject) => {
    ws.once('open', resolveOpen)
    ws.once('error', reject)
  })
  return ws
}

async function expectRejected(path: string, origin = ALLOWED_ORIGIN): Promise<void> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { origin })
  await new Promise<void>((resolveRejected, reject) => {
    ws.once('open', () => reject(new Error('unexpected WebSocket upgrade')))
    ws.once('unexpected-response', (_request, response) => {
      response.resume()
      resolveRejected()
    })
    ws.once('error', () => resolveRejected())
    ws.once('close', () => resolveRejected())
  })
  ws.terminate()
}

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'yaco-ws-'))
  await chmod(home, 0o775)
  tmux('new-session', '-d', '-s', 'keep', 'sleep 600') // Else the server ends with the last session of a test.
  // For the server, a terminal of a session with `late` in its name attaches late.
  const bin = join(home, 'bin')
  await mkdir(bin)
  const realTmux = execFileSync('/bin/sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim()
  await writeFile(join(bin, 'tmux'), `#!/bin/sh\ncase "$1 $3" in 'attach-session =late'*) sleep 0.5;; esac\nexec '${realTmux}' "$@"\n`, { mode: 0o755 })
  await mkdir(join(home, 'ui'))
  await writeFile(join(home, 'ui', 'index.html'), '<p>app</p>')
  port = await freePort()
  child = spawn(process.execPath, ['--conditions=development', '--import', 'tsx', 'src/index.ts'], {
    cwd: SERVER_ROOT,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      YACO_HOME: home,
      YACO_UI_DIST: join(home, 'ui'),
      YACO_REPO_ROOT: undefined,
      WORKFLOW_PORT: String(port),
      WORKFLOW_CORS_ORIGINS: ALLOWED_ORIGIN,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout?.on('data', (chunk) => { stdout += chunk.toString() })
  child.stderr?.on('data', (chunk) => { stderr += chunk.toString() })
  child.once('exit', (code) => {
    if (code && code !== 0) stderr += `\nserver exited ${code}`
  })
  await waitForHealth()
}, 70_000)

afterAll(async () => {
  child?.kill('SIGTERM')
  if (child && child.exitCode === null) {
    const force = setTimeout(() => child.kill('SIGKILL'), 3000) // It hangs.
    await new Promise<void>((resolveExit) => child.once('exit', () => resolveExit()))
    clearTimeout(force)
  }
  if (home) tmux('kill-session', '-t', '=keep')
  await rm(home, { recursive: true, force: true, maxRetries: 5 })
})

describe('server WebSocket upgrade routing', () => {
  it('accepts the exact Codex voice path for an allowed origin', async () => {
    const ws = await connect('/ws/voice/codex')
    ws.close()
  })

  it('rejects a disallowed voice origin and every unknown path', async () => {
    await expectRejected('/ws/voice/codex', 'https://evil.example')
    await expectRejected('/ws/voice/codex/extra')
    await expectRejected('/ws/not-a-route')
  })

  it('sends the signals to a page, and not to a page of another origin', async () => {
    await expectRejected('/ws/notifications', 'https://evil.example')
    const ws = await connect('/ws/notifications')
    const messages: unknown[] = []
    ws.on('message', data => messages.push(JSON.parse(String(data))))
    await writeFile(join(home, 'schedules.json'), '{}')
    await vi.waitFor(() => expect(messages).toContainEqual({ event: 'refresh', data: 'sessions' }), { timeout: 20_000 })
    ws.close()
  })

  it('closes the socket of a malformed upgrade path', async () => {
    for (const path of ['/ws/terminal/%zz', '//']) {
      const socket = createConnection(port, '127.0.0.1')
      socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`)
      await new Promise((resolveClosed) => socket.once('close', resolveClosed).on('error', () => {}).resume())
    }
    expect(stderr).not.toContain('uncaughtException')
  })

  it('continues to route terminal sockets through the terminal attach path', async () => {
    const name = `missing-terminal-${process.pid}`
    const ws = await connect(`/ws/terminal/${name}`)
    await vi.waitFor(() => expect(stdout).toContain(`[ws] terminal attached: ${name}`), { timeout: 20_000 })
    expect(stderr).not.toContain('uncaughtException')
    ws.close()
  })

  it('answers a resize with an empty message', async () => {
    const name = `resize-answer-${process.pid}`
    tmux('new-session', '-d', '-s', name, 'cat')
    try {
      const ws = await connect(`/ws/terminal/${name}`)
      const messages: string[] = []
      ws.on('message', data => messages.push(data.toString()))
      ws.send(JSON.stringify({ type: 'resize', cols: 80, rows: 24 }))
      await vi.waitFor(() => expect(messages).toContain(''), { timeout: 20_000 })
      ws.close()
    } finally {
      tmux('kill-session', '-t', name)
    }
  })

  it('gives the window to another device while the terminal is hidden', async () => {
    const name = `hidden-size-${process.pid}`
    tmux('new-session', '-d', '-s', name, 'cat')
    const isWidth = (width: number) => vi.waitFor(() =>
      expect(tmux('display-message', '-p', '-t', `=${name}:`, '#{window_width}').trim()).toBe(String(width)), { timeout: 20_000 })
    const show = (ws: WebSocket, cols: number, rows: number) => ws.send(JSON.stringify({ type: 'resize', cols, rows, claim: true }))
    try {
      const alone = await connect(`/ws/terminal/${name}?cols=120&rows=40`)
      show(alone, 120, 40)
      await isWidth(120)
      alone.send(JSON.stringify({ type: 'hidden' }))
      const phone = await connect(`/ws/terminal/${name}?cols=50&rows=40`)
      show(phone, 50, 40)
      await isWidth(50)
      const desktop = await connect(`/ws/terminal/${name}?cols=200&rows=50`)
      show(desktop, 200, 50)
      await isWidth(200)
      desktop.send(JSON.stringify({ type: 'hidden' }))
      await isWidth(50)
      show(desktop, 200, 50)
      await isWidth(200)
      desktop.send(JSON.stringify({ type: 'hidden' }))
      show(desktop, 200, 50)
      await new Promise(resolve => setTimeout(resolve, 500))
      await isWidth(200)
      expect(tmux('capture-pane', '-p', '-t', `=${name}:`)).not.toContain('hidden')
      for (const ws of [alone, phone, desktop]) ws.close()
    } finally {
      tmux('kill-session', '-t', name)
    }
  })

  it('gives the window to another device when the terminal is hidden before its attach is complete', async () => {
    const name = `late-${process.pid}`
    tmux('new-session', '-d', '-s', name, 'cat')
    try {
      const phone = await connect(`/ws/terminal/${name}?cols=50&rows=40`)
      await vi.waitFor(() => expect(tmux('list-clients', '-t', `=${name}`, '-F', '#{client_width}').trim()).toBe('50'), { timeout: 20_000 })
      const desktop = await connect(`/ws/terminal/${name}?cols=200&rows=50`)
      desktop.send(JSON.stringify({ type: 'hidden' }))
      await vi.waitFor(() => expect(tmux('list-clients', '-t', `=${name}`, '-F', '#{client_width} #{client_flags}')).toMatch(/^200 .*ignore-size/m), { timeout: 20_000 })
      expect(tmux('display-message', '-p', '-t', `=${name}:`, '#{window_width}').trim()).toBe('50')
      for (const ws of [phone, desktop]) ws.close()
    } finally {
      tmux('kill-session', '-t', `=${name}`)
    }
  })

  it('keeps the input that arrives while a shell session attaches', async () => {
    const name = `early-input-${process.pid}`
    tmux('new-session', '-d', '-s', name, 'cat')
    const states = join(home, 'shell-sessions')
    await mkdir(states, { recursive: true })
    await writeFile(join(states, `${name}.json`), JSON.stringify({ name, project: 'p', cwd: home, createdAt: new Date().toISOString() }))
    try {
      const ws = await connect(`/ws/terminal/${name}`)
      ws.send(JSON.stringify({ type: 'input', data: 'EARLY\r' }))
      await vi.waitFor(() => expect(tmux('capture-pane', '-p', '-t', name)).toContain('EARLY'), { timeout: 20_000 })

      ws.close()
      await vi.waitFor(() => expect(tmux('list-clients', '-t', name)).toBe(''), { timeout: 20_000 })

      const gone = await connect(`/ws/terminal/${name}`)
      gone.terminate()
      await new Promise(resolve => setTimeout(resolve, 1_000))
      expect(tmux('list-clients', '-t', name), 'a client that left holds no attach').toBe('')
    } finally {
      tmux('kill-session', '-t', name)
    }
  })
})

it('says that the session ended only when it did, not for a detach', async () => {
  const name = `detach-${process.pid}`
  tmux('new-session', '-d', '-s', name, 'cat')
  const attach = async () => {
    const ws = await connect(`/ws/terminal/${name}`)
    await new Promise(resolveOutput => ws.once('message', resolveOutput))
    return { ended: new Promise<number>(resolveClosed => ws.once('close', resolveClosed)) }
  }
  const detached = await attach()
  tmux('detach-client', '-s', name)
  expect(await detached.ended).toBe(4004)
  const killed = await attach()
  tmux('kill-session', '-t', name)
  expect(await killed.ended).toBe(4001)
})

describe('an attach with the old name of a session', () => {
  const statePath = (name: string) => join(home, 'sessions', `${name}.json`)
  const crumbPath = (name: string) => join(home, 'sessions', `.renamed-${name}`)
  const writeState = (name: string) => writeFile(statePath(name), JSON.stringify({ handle: name, provider: 'claude', status: 'idle' }))
  const closeCode = (ws: WebSocket) => new Promise<number>(resolveClosed => ws.once('close', resolveClosed))
  /** What `yaco agent rename` does after tmux has the new name. */
  const moveState = async (from: string, to: string) => {
    await writeState(to)
    await writeFile(crumbPath(from), to)
    await rm(statePath(from))
  }
  beforeAll(() => mkdir(join(home, 'sessions'), { recursive: true }))

  it.each([['after', 0], ['during', 1500]])('gets the session %s a rename, and so does its input', async (_when, delayMs) => {
    const [from, to] = [`old-${delayMs}-${process.pid}`, `new-${delayMs}-${process.pid}`]
    await writeState(from)
    tmux('new-session', '-d', '-s', to, 'cat')
    try {
      if (!delayMs) await moveState(from, to)
      const ws = await connect(`/ws/terminal/${from}`)
      const messages: string[] = []
      ws.on('message', data => messages.push(data.toString()))
      ws.send(JSON.stringify({ type: 'text-paste', data: 'DICTATED' }))
      if (delayMs) {
        await new Promise(resolveWait => setTimeout(resolveWait, delayMs))
        await moveState(from, to)
      }
      await vi.waitFor(() => expect(tmux('capture-pane', '-p', '-t', to)).toContain('DICTATED'), { timeout: 20_000 })
      expect(messages.join('')).not.toContain("can't find session")
      expect(ws.readyState).toBe(WebSocket.OPEN)
      ws.close()
    } finally {
      tmux('kill-session', '-t', to)
    }
  })

  it('is refused when the session ended, also when an earlier one with this name has another name now', async () => {
    const [ended, other] = [`ended-${process.pid}`, `other-${process.pid}`]
    tmux('new-session', '-d', '-s', other, 'cat')
    try {
      expect(await closeCode(await connect(`/ws/terminal/${ended}`))).toBe(4001)
      await writeState(other)
      await writeFile(crumbPath(ended), other)
      const hourAgo = Date.now() / 1000 - 3600
      await utimes(crumbPath(ended), hourAgo, hourAgo)
      expect(await closeCode(await connect(`/ws/terminal/${ended}`))).toBe(4001)
    } finally {
      tmux('kill-session', '-t', other)
    }
  })
})

describe('terminal input', () => {
  it('types keys after the paste that came before them', async () => {
    const name = `paste-order-${process.pid}`
    tmux('new-session', '-d', '-s', name, 'cat -v')
    try {
      const ws = await connect(`/ws/terminal/${name}`)
      ws.send(JSON.stringify({ type: 'text-paste', data: 'PASTE' }))
      ws.send(JSON.stringify({ type: 'input', data: 'KEY\r' }))
      await vi.waitFor(() => expect(tmux('capture-pane', '-p', '-t', name)).toContain('PASTEKEY'), { timeout: 20_000 })
      ws.close()
    } finally {
      tmux('kill-session', '-t', name)
    }
  })
})

it('tells the page in a binary message why an image was not pasted', async () => {
  const name = `image-paste-${process.pid}`
  tmux('new-session', '-d', '-s', name, 'cat')
  try {
    const ws = await connect(`/ws/terminal/${name}`)
    const reports: unknown[] = []
    ws.on('message', (data, isBinary) => { if (isBinary) reports.push(JSON.parse(String(data))) })
    ws.send(JSON.stringify({ type: 'image-paste', mime: 'image/jpeg', base64: 'AAAA' }))
    await vi.waitFor(() => expect(reports).toEqual([{ type: 'image-paste-failed', reason: expect.stringContaining('image/jpeg') }]), { timeout: 20_000 })
    ws.close()
  } finally {
    tmux('kill-session', '-t', name)
  }
})

describe('terminal theme', () => {
  // tmux 3.6 is the first one that listens to a theme report.
  const [major, minor] = execFileSync('tmux', ['-V'], { encoding: 'utf8' }).match(/\d+/g)!.map(Number)
  it.skipIf(major * 100 + minor < 306)('gives an agent the new background after a theme change', async () => {
    const name = `theme-${process.pid}`
    const ask = String.raw`stty -echo -icanon min 0 time 3; while :; do printf '\033]11;?\033\\'; echo "bg $(dd bs=64 count=1 2>/dev/null | tr -cd 'a-f0-9/')"; done`
    await mkdir(join(home, 'sessions'), { recursive: true })
    await writeFile(join(home, 'sessions', `${name}.json`), JSON.stringify({ provider: 'codex' }))
    tmux('new-session', '-d', '-s', name, 'bash', '-c', ask)
    const seen = (color: string) => vi.waitFor(() => expect(tmux('capture-pane', '-p', '-t', name).trim().split('\n').at(-1)).toContain(color), { timeout: 20_000 })
    try {
      const ws = await connect(`/ws/terminal/${name}?bg=%23fdf6e3&fg=%23657b83&cursor=%23657b83`)
      await seen('fdfd/f6f6/e3e3')
      ws.send(JSON.stringify({ type: 'terminal-theme', foreground: '#839496', background: '#002b36', cursor: '#839496' }))
      await seen('0000/2b2b/3636')
      ws.close()
    } finally {
      tmux('kill-session', '-t', name)
    }
  })
})

describe('server HTTP fallback routing', () => {
  it('answers an unknown API path with a JSON 404, not the UI page', async () => {
    for (const method of ['GET', 'POST']) {
      const response = await fetch(`http://127.0.0.1:${port}/api/not-a-route`, { method })
      expect(response.status).toBe(404)
      expect(await response.json()).toEqual({ error: `no API route ${method} /api/not-a-route` })
    }
  })

  it('still serves real API routes and the UI fallback for client paths', async () => {
    expect((await fetch(`http://127.0.0.1:${port}/api/health`)).status).toBe(200)
    expect((await fetch(`http://127.0.0.1:${port}/api/attention/feed`)).status).toBe(200)
    const page = await fetch(`http://127.0.0.1:${port}/some/client/route`)
    expect(await page.text()).toBe('<p>app</p>')
    expect(page.headers.get('vary')).toBe('Accept-Encoding, Origin')
  })
})

describe('server origin guard', () => {
  const url = () => `http://127.0.0.1:${port}/api/ui-state/pinned-sessions?project=p`
  const put = (origin?: string) => fetch(url(), {
    method: 'PUT',
    headers: { 'Content-Type': 'text/plain', ...(origin && { Origin: origin }) },
    body: JSON.stringify({ sessions: [origin ?? 'none'] }),
  })

  it('refuses a write from a page of another origin, before it has an effect', async () => {
    for (const origin of ['https://evil.example', 'null']) expect((await put(origin)).status).toBe(403)
    expect(await (await fetch(url())).json()).toEqual([])
  })

  it('refuses it also for a push subscription, which would send the notices to that page', async () => {
    const subscribe = (origin: string) => fetch(`http://127.0.0.1:${port}/api/push/subscribe`, {
      method: 'POST', headers: { 'Content-Type': 'text/plain', Origin: origin }, body: '{}',
    })
    for (const origin of ['https://evil.example', 'null']) expect((await subscribe(origin)).status).toBe(403)
    expect((await subscribe(ALLOWED_ORIGIN)).status).toBe(400) // No subscription.
  })

  it('takes a write from an allowed origin and from a client that is no page', async () => {
    expect((await put(ALLOWED_ORIGIN)).status).toBe(204)
    expect((await put()).status).toBe(204)
  })
})

describe('server host guard', () => {
  /** `fetch` cannot set the Host header. An upgrade that is refused has no answer: null. */
  const statusFor = (host: string, path: string, headers: Record<string, string> = {}) =>
    new Promise<number | null>((resolveStatus) => {
      request({ port, host: '127.0.0.1', path, headers: { Host: host, ...headers } }, (response) => {
        response.resume()
        resolveStatus(response.statusCode!)
      }).on('upgrade', (response, socket) => { socket.destroy(); resolveStatus(response.statusCode!) })
        .on('error', () => resolveStatus(null))
        .end()
    })
  const UPGRADE = { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' }

  it('refuses a name that is not its own, on each kind of request', async () => {
    for (const path of ['/api/health', '/api/projects', '/']) {
      expect(await statusFor('evil.example', path)).toBe(403)
      expect(await statusFor(`evil.example:${port}`, path)).toBe(403)
    }
    expect(await statusFor('evil.example', '/ws/voice/codex', UPGRADE)).toBeNull()
  })

  it('answers to its addresses, its local names and the names of the allowed origins', async () => {
    for (const host of ['localhost', `127.0.0.1:${port}`, '[::1]:3001', '100.64.0.7:3001', 'desktop.local', 'allowed.test']) {
      expect(await statusFor(host, '/api/health')).toBe(200)
    }
    expect(await statusFor('allowed.test', '/ws/voice/codex', UPGRADE)).toBe(101)
  })
})

describe('server and other sites', () => {
  const get = (path: string, headers?: Record<string, string>) => fetch(`http://127.0.0.1:${port}${path}`, { headers })

  it('refuses an API read that a page of another site causes', async () => {
    expect((await get('/api/projects', { 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403)
    expect((await get('/api/projects', { 'Sec-Fetch-Site': 'cross-site', Origin: ALLOWED_ORIGIN })).status).toBe(200)
    expect((await get('/api/projects', { 'Sec-Fetch-Site': 'same-origin' })).status).toBe(200)
  })

  it('lets no other site put the app in a frame, and no browser guess a type', async () => {
    for (const path of ['/', '/api/projects']) {
      const { headers } = await get(path)
      expect(headers.get('x-frame-options')).toBe('SAMEORIGIN')
      expect(headers.get('x-content-type-options')).toBe('nosniff')
    }
  })
})

it('closes the state folder to other users', async () => {
  expect((await stat(home)).mode & 0o777).toBe(0o700)
})

// The last test: the server has no log after it.
it('goes on when nobody reads its log', async () => {
  child.stdout!.destroy()
  child.stderr!.destroy()
  const ws = await connect('/ws/terminal/none') // Logs that it cannot attach.
  await new Promise((resolveClosed) => ws.once('close', resolveClosed))
  const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(20_000) })
  expect(response.ok).toBe(true)
})
