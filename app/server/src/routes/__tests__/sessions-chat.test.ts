/** Chat routes: transcript pages, send and interrupt.
 *
 *  Real state files and a real provider log under a temporary HOME; `yaco` and
 *  `tmux` are stubs that record their argv and stdin, so the tests see exactly
 *  what would reach the agent's pane. */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const originalEnv = { ...process.env }
const CWD = '/tmp/yaco-app-chat'

let home: string
let calls: string
let sessionRoutes: typeof import('../sessions').sessionRoutes

function stub(path: string, body: string): void {
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`)
  chmodSync(path, 0o755)
}

function writeState(handle: string, status: string, extra: object = {}): void {
  writeFileSync(join(home, 'yaco', 'sessions', `${handle}.json`), JSON.stringify({
    handle, provider: 'claude', sessionPath: CWD, sessionId: `id-${handle}`, pid: 1, status,
    createdAt: new Date(0).toISOString(), ...extra,
  }))
}

function recorded(name: string): string | null {
  const path = join(calls, name)
  return existsSync(path) ? readFileSync(path, 'utf-8') : null
}

const post = (path: string, body?: unknown) => sessionRoutes.request(path, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: typeof body === 'string' ? body : JSON.stringify(body),
})

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'yaco-app-chat-'))
  calls = join(home, 'calls')
  const bin = join(home, 'bin')
  mkdirSync(join(home, 'yaco', 'sessions'), { recursive: true })
  mkdirSync(bin)
  stub(join(bin, 'yaco'), `
    printf '%s\\n' "$@" > '${calls}/yaco.argv'
    cat > '${calls}/yaco.stdin'
    [ -e '${calls}/typed' ] && { echo '{"ok":false,"error":{"code":"CONFLICT","message":"the box holds text"}}' >&2; exit 1; }
    [ -e '${calls}/locked' ] && { echo '{"ok":false,"error":{"code":"LOCK","message":"another send is at work"}}' >&2; exit 1; }
    [ -e '${calls}/fail' ] && { echo '{"ok":false,"error":{"code":"INTERNAL","message":"no pane"}}' >&2; exit 5; }
    [ -e '${calls}/ended' ] && { echo '{"ok":true,"data":{"interrupted":false}}'; exit 0; }
    echo '{"ok":true,"data":{"interrupted":true}}'`)
  stub(join(bin, 'tmux'), `printf '%s\\n' "$*" >> '${calls}/tmux.argv'
    [ "$1" = capture-pane ] && { [ -e '${calls}/screen' ] || exit 1; cat '${calls}/screen'; }
    exit 0`)
  process.env.HOME = home
  process.env.YACO_HOME = join(home, 'yaco')
  process.env.YACO_PATH = join(bin, 'yaco')
  process.env.PATH = `${bin}:${originalEnv.PATH}`
  ;({ sessionRoutes } = await import('../sessions'))
})

beforeEach(() => {
  rmSync(calls, { recursive: true, force: true })
  mkdirSync(calls)
})

afterAll(() => {
  process.env = originalEnv
  rmSync(home, { recursive: true, force: true })
})

describe('GET /:handle/chat', () => {
  beforeAll(() => {
    writeState('reader', 'idle')
    const dir = join(home, '.claude', 'projects', CWD.replace(/[^a-zA-Z0-9-]/g, '-'))
    mkdirSync(dir, { recursive: true })
    const line = (text: string) => `${JSON.stringify({ type: 'user', message: { content: text } })}\n`
    writeFileSync(join(dir, 'id-reader.jsonl'), line('one') + line('two'))
  })

  it('returns the newest page, an older page and an empty poll', async () => {
    const res = await sessionRoutes.request('/reader/chat')
    expect(res.status).toBe(200)
    const page = await res.json()
    expect(page).toMatchObject({
      logId: 'id-reader', start: 0, items: [{ key: '0:0', kind: 'user', text: 'one' }, { kind: 'user', text: 'two' }],
    })

    const second = Number(page.items[1].key.split(':')[0])
    const older = await (await sessionRoutes.request(`/reader/chat?before=${second}`)).json()
    expect(older).toMatchObject({ start: 0, end: second, items: [{ text: 'one' }] })

    const poll = await (await sessionRoutes.request(`/reader/chat?after=${page.end}`)).json()
    expect(poll).toEqual({ logId: 'id-reader', items: [], start: page.end, end: page.end })
  })

  it('returns an empty page for a session that has no log', async () => {
    writeState('fresh', 'starting')
    const res = await sessionRoutes.request('/fresh/chat')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ logId: null, items: [], start: 0, end: 0 })
  })

  it.each(['before=-1', 'after=1.5', 'before=x', 'after=', 'after=1e3', 'before=99999999999999999999', 'before=1&after=1', 'after=0&after=bad', 'before=0&before=0'])(
    'rejects %s with 400', async (query) => {
      expect((await sessionRoutes.request(`/reader/chat?${query}`)).status).toBe(400)
    })

  it('answers 404 for an unknown session and 400 for an invalid name', async () => {
    expect((await sessionRoutes.request('/ghost/chat')).status).toBe(404)
    expect((await sessionRoutes.request('/bad%2Fname/chat')).status).toBe(400)
  })
})

describe('POST /:handle/send', () => {
  it.each(['--json is a flag\n  second line\n', '-n', '--stdin'])('sends %j verbatim through stdin', async (text) => {
    writeState('worker', 'idle')
    expect((await post('/worker/send', { text })).status).toBe(200)
    expect(recorded('yaco.argv')).toBe('agent\nsend\nworker\n--stdin\n--if-ready\n--json\n')
    expect(recorded('yaco.stdin')).toBe(text)
  })

  it('sends while the agent is processing', async () => {
    writeState('worker', 'processing')
    expect((await post('/worker/send', { text: 'queue this' })).status).toBe(200)
    expect(recorded('yaco.stdin')).toBe('queue this')
  })

  it.each(['permission', 'question', 'trust'])('refuses with 409 while blocked on %s, and sends nothing', async (blockReason) => {
    writeState('worker', 'blocked', { blockReason })
    expect((await post('/worker/send', { text: 'yes' })).status).toBe(409)
    expect(recorded('yaco.argv')).toBeNull()
  })

  it.each(['starting', 'crashed'])('refuses with 409 while %s, and sends nothing', async (status) => {
    writeState('worker', status)
    expect((await post('/worker/send', { text: 'yes' })).status).toBe(409)
    expect(recorded('yaco.argv')).toBeNull()
  })

  it.each([{}, { text: '' }, { text: ' \n' }, { text: 5 }, null, '{bad'])('rejects body %j with 400', async (body) => {
    writeState('worker', 'idle')
    expect((await post('/worker/send', body)).status).toBe(400)
    expect(recorded('yaco.argv')).toBeNull()
  })

  it('answers 409 with the reason when the input box holds typed text', async () => {
    writeState('worker', 'idle')
    writeFileSync(join(calls, 'typed'), '')
    const res = await post('/worker/send', { text: 'hi' })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'the box holds text' })
  })

  it('answers 404 for an unknown session and 500 with the reason when the send fails', async () => {
    expect((await post('/ghost/send', { text: 'hi' })).status).toBe(404)
    writeState('worker', 'idle')
    writeFileSync(join(calls, 'fail'), '')
    const res = await post('/worker/send', { text: 'hi' })
    expect(res.status).toBe(500)
    expect((await res.json()).error).toContain('no pane')
  })
})

describe('POST /:handle/pause and /resume', () => {
  it('send only to a session that is ready', async () => {
    expect((await post('/worker/resume', { prompt: '- go on' })).status).toBe(200)
    expect(recorded('yaco.stdin')).toBe('- go on')
    expect(recorded('yaco.argv')).toBe('agent\nsend\nworker\n--stdin\n--if-ready\n--json\n')
    expect((await post('/worker/resume', {})).status).toBe(200)
    expect(recorded('yaco.stdin')).toBe('continue')
    expect((await post('/worker/pause')).status).toBe(200)
    expect(recorded('yaco.stdin')).toBe('/stop')
    expect(recorded('yaco.argv')).toBe('agent\nsend\nworker\n--stdin\n--if-ready\n--json\n')
  })

  it.each(['pause', 'resume'])('%s answers 409 with the reason of a refusal', async (route) => {
    writeFileSync(join(calls, 'typed'), '')
    const res = await post(`/worker/${route}`, {})
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'the box holds text' })
  })

  it('rejects a prompt that is not a string, and starts nothing', async () => {
    expect((await post('/worker/resume', { prompt: {} })).status).toBe(400)
    expect(recorded('yaco.argv')).toBeNull()
  })
})

const RULE = '─'.repeat(20)
const claudeBox = (text: string) => `${RULE}\n❯\u00a0${text}\n${RULE}\n  status line\n`
const GHOST = claudeBox('\x1b[38;5;240mRun the tests.\x1b[39m')

describe('POST /:handle/interrupt', () => {
  it.each([
    ['a returned prompt', claudeBox('write a poem'), true],
    ['an empty box', claudeBox(''), false],
    ['a hint', GHOST, false],
  ])('stops the turn through the CLI, then reports %s', async (_what, screen, inputHeld) => {
    writeState('worker', 'processing')
    writeFileSync(join(calls, 'screen'), screen)
    const res = await post('/worker/interrupt')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ inputHeld })
    expect(recorded('yaco.argv')).toBe('agent\ninterrupt\nworker\n--json\n')
    expect(recorded('tmux.argv')).toBe('capture-pane -p -e -t =worker:\n')
  })

  it('is a success when only the look at the input box fails', async () => {
    writeState('worker', 'processing')
    const res = await post('/worker/interrupt')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ inputHeld: false })
  })

  it('is a success when no turn runs, and does not look at the input box', async () => {
    writeState('worker', 'idle')
    writeFileSync(join(calls, 'ended'), '')
    writeFileSync(join(calls, 'screen'), claudeBox('a draft'))
    const res = await post('/worker/interrupt')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ inputHeld: false })
    expect(recorded('tmux.argv')).toBeNull()
  })

  it.each([['typed', 'the box holds text'], ['locked', 'another send is at work']])(
    'answers 409 with the reason of a refusal (%s)', async (failure, error) => {
      writeState('worker', 'processing')
      writeFileSync(join(calls, failure), '')
      const res = await post('/worker/interrupt')
      expect(res.status).toBe(409)
      expect(await res.json()).toEqual({ error })
      expect(recorded('tmux.argv')).toBeNull()
    })

  it('answers 404 for an unknown session', async () => {
    expect((await post('/ghost/interrupt')).status).toBe(404)
  })
})

describe('GET /:handle/suggestion', () => {
  const get = async (handle: string) => {
    const res = await sessionRoutes.request(`/${handle}/suggestion`)
    return { status: res.status, body: await res.json() }
  }

  it('reads the suggested reply of an idle session from one capture', async () => {
    writeState('worker', 'idle')
    writeFileSync(join(calls, 'screen'), GHOST)
    expect(await get('worker')).toEqual({ status: 200, body: { text: 'Run the tests.' } })
    expect(recorded('tmux.argv')).toBe('capture-pane -p -e -t =worker:\n')
  })

  it.each([['processing', 'claude'], ['blocked', 'claude'], ['idle', 'codex']])(
    'is null and spawns nothing for a %s %s session', async (status, provider) => {
      writeState('worker', status, { provider })
      writeFileSync(join(calls, 'screen'), GHOST)
      expect(await get('worker')).toEqual({ status: 200, body: { text: null } })
      expect(recorded('tmux.argv')).toBeNull()
    })

  it('answers 404 for an unknown session, 400 for a bad name, 500 without a pane', async () => {
    expect((await get('ghost')).status).toBe(404)
    expect((await get('bad%2Fname')).status).toBe(400)
    writeState('worker', 'idle')
    expect((await get('worker')).status).toBe(500)
  })
})
