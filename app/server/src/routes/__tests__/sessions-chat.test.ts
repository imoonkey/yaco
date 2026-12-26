/** Chat routes: transcript pages, send and interrupt.
 *
 *  Real state files and a real provider log under a temporary HOME; `yaco` and
 *  `tmux` are stubs that record their argv and stdin, so the tests see exactly
 *  what would reach the agent's pane. */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addSSEClient, removeSSEClient } from '../../lib/notify'
import { stopChatWatches } from '../../lib/chat-watch'
import { stopLiveText } from '../../lib/live-text-lease'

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
    [ -e '${calls}/error' ] && { cat '${calls}/error' >&2; exit 1; }
    [ -e '${calls}/typed' ] && { echo '{"ok":false,"error":{"code":"CONFLICT","message":"the box holds text"}}' >&2; exit 1; }
    [ -e '${calls}/locked' ] && { echo '{"ok":false,"error":{"code":"LOCK","message":"another send is at work"}}' >&2; exit 1; }
    [ -e '${calls}/fail' ] && { echo '{"ok":false,"error":{"code":"INTERNAL","message":"no pane"}}' >&2; exit 5; }
    [ -e '${calls}/proved' ] && { echo '{"ok":true,"data":{"interrupted":true,"ended":true}}'; exit 0; }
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
  stopChatWatches()
  void stopLiveText()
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

  it('gives a picture of a prompt, and only a picture', async () => {
    writeState('album', 'idle')
    const png = Buffer.from('\x89PNG\r\n\x1a\nrest', 'latin1')
    const block = (data: Buffer) => ({ type: 'image', source: { type: 'base64', media_type: 'text/html', data: data.toString('base64') } })
    const line = (...content: object[]) => `${JSON.stringify({ type: 'user', message: { content } })}\n`
    const log = join(home, '.claude', 'projects', CWD.replace(/[^a-zA-Z0-9-]/g, '-'), 'id-album.jsonl')
    writeFileSync(log, line(block(png), block(Buffer.from('<script>')), block(Buffer.concat([png, Buffer.alloc(10 * 1024 * 1024)]))))
    const get = (path: string) => sessionRoutes.request(`/${path}`)

    const res = await get('album/chat-images/id-album/0/0')
    expect(res.status).toBe(200)
    expect(Object.fromEntries(res.headers)).toMatchObject({ 'content-type': 'image/png', 'x-content-type-options': 'nosniff', 'cache-control': expect.stringContaining('private') })
    expect(Buffer.from(await res.arrayBuffer()).equals(png)).toBe(true)
    const statuses = ['album/chat-images/id-album/0/1', 'album/chat-images/id-album/0/2', 'album/chat-images/id-album/0/3', 'album/chat-images/id-other/0/0',
      'album/chat-images/..%2Fid-album/0/0', 'album/chat-images/id-album/-1/0', 'ghost/chat-images/id-album/0/0'].map(async path => (await get(path)).status)
    expect(await Promise.all(statuses)).toEqual([404, 413, 404, 404, 404, 404, 404])
  })

  it('gives all of a text that a page has cut, as plain text', async () => {
    writeState('long', 'idle')
    const line = (text: string) => `${JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: text }] } })}\n`
    const [all, huge] = [`<script>${'x'.repeat(9000)}`, 'y'.repeat(2_000_001)]
    writeFileSync(join(home, '.claude', 'projects', CWD.replace(/[^a-zA-Z0-9-]/g, '-'), 'id-long.jsonl'), line(all) + line(huge))
    const get = (path: string) => sessionRoutes.request(`/${path}`)

    const res = await get('long/chat-texts/id-long/0/0/text')
    expect(Object.fromEntries(res.headers)).toMatchObject({ 'content-type': expect.stringContaining('text/plain'), 'x-content-type-options': 'nosniff', 'cache-control': expect.stringContaining('private') })
    expect(await res.text()).toBe(all)
    const statuses = [`id-long/${line(all).length}/0/text`, 'id-long/0/1/text', 'id-long/0/0/diff', 'id-long/0/0/other', 'id-other/0/0/text', 'id-long/0/0/text?agent=../x']
      .map(async path => (await get(`long/chat-texts/${path}`)).status)
    expect(await Promise.all(statuses)).toEqual([413, 404, 404, 404, 404, 404])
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
    expect(poll).toEqual({ logId: 'id-reader', items: [], start: page.end, end: page.end, context: { process: new Date(0).toISOString(), compacting: false, place: null, background: null, running: null }, live: null })
  })

  it('gives a large page only before an offset', async () => {
    const { end } = await (await sessionRoutes.request('/reader/chat')).json()
    const res = await sessionRoutes.request(`/reader/chat?before=${end}&large=1`)
    expect(await res.json()).toMatchObject({ start: 0, end, items: [{ text: 'one' }, { text: 'two' }] })
    for (const query of ['large=1', `after=${end}&large=1`, `before=${end}&large=yes`]) {
      expect((await sessionRoutes.request(`/reader/chat?${query}`)).status).toBe(400)
    }
  })

  it('reads the log of a subagent, and nothing of another session', async () => {
    const folder = join(home, '.claude', 'projects', CWD.replace(/[^a-zA-Z0-9-]/g, '-'))
    const put = (owner: string, id: string) => {
      mkdirSync(join(folder, owner, 'subagents'), { recursive: true })
      writeFileSync(join(folder, owner, 'subagents', `agent-${id}.meta.json`), JSON.stringify({ description: 'Look', toolUseId: `call-${id}` }))
      writeFileSync(join(folder, owner, 'subagents', `agent-${id}.jsonl`), `${JSON.stringify({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: `I am ${id}` }] } })}\n`)
    }
    put('id-reader', 'a1')
    put('id-other', 'b1')
    for (const id of ['a1', 'call-a1']) {
      expect(await (await sessionRoutes.request(`/reader/subagents/${id}/chat`)).json())
        .toMatchObject({ subagent: { name: 'Look' }, items: [{ kind: 'assistant', text: 'I am a1' }] })
    }
    for (const id of ['b1', 'call-b1', '..%2F..%2Fid-other%2Fsubagents%2Fagent-b1']) {
      expect((await sessionRoutes.request(`/reader/subagents/${id}/chat`)).status).toBe(404)
    }
    expect((await sessionRoutes.request('/reader/subagents/a1/chat?after=x')).status).toBe(400)
    const steps = await sessionRoutes.request('/reader/subagent-steps?agent=a1&agent=b1&agent=..%2Fb1')
    expect(await steps.json()).toEqual({ a1: 'I am a1' })
    expect((await sessionRoutes.request(`/reader/subagent-steps?${'agent=a&'.repeat(51)}`)).status).toBe(400)
  })

  it('a read makes the next change of the log signal its session', async () => {
    const signals: string[] = []
    const client = (event: string, data: string) => { if (event === 'chat') signals.push(data) }
    addSSEClient(client)
    writeState('watched', 'idle')
    const log = join(home, '.claude', 'projects', CWD.replace(/[^a-zA-Z0-9-]/g, '-'), 'id-watched.jsonl')
    writeFileSync(log, '')
    await sessionRoutes.request('/watched/chat')
    appendFileSync(log, '{}\n')
    await vi.waitFor(() => expect(signals).toEqual(['watched']))
    removeSSEClient(client)
  })

  it('tells what the agent does now, and signals when that changes', async () => {
    const signals: string[] = []
    const client = (event: string, data: string) => { if (event === 'chat') signals.push(data) }
    addSSEClient(client)
    const turn = { id: 'A', startedAt: '2026-12-23T10:00:00.000Z' }
    writeState('busy', 'processing', { turn })
    const dir = join(home, 'yaco', 'running', 'busy')
    mkdirSync(dir, { recursive: true })
    const live = async () => (await (await sessionRoutes.request('/busy/chat')).json()).live
    expect(await live()).toEqual({ turn: 'A', startedAt: turn.startedAt, tools: [] })

    const tool = { id: 't1', tool: 'Bash', detail: 'sleep 8', startedAt: turn.startedAt }
    writeFileSync(join(dir, 'A.t1.json'), JSON.stringify(tool))
    await vi.waitFor(() => expect(signals).toEqual(['busy']))
    expect((await live()).tools).toEqual([tool])

    writeState('busy', 'idle', { turn })
    expect(await live()).toBeNull()
    removeSSEClient(client)
  })

  it('asks for the text of a reply, tells it, and signals each piece', async () => {
    const signals: string[] = []
    const client = (event: string, data: string) => { if (event === 'chat') signals.push(data) }
    writeState('writer', 'processing', { turn: { id: 'A', startedAt: '2026-12-23T10:00:00.000Z' } })
    const file = join(home, 'yaco', 'live-text', 'id-writer.jsonl')
    const text = async () => (await (await sessionRoutes.request('/writer/chat')).json()).live.text
    expect(await text()).toBeUndefined()
    addSSEClient(client)
    const piece = (index: number, delta: string) => appendFileSync(file, `1800000000\t${JSON.stringify({ session_id: 'id-writer', prompt_id: 'A', message_id: 'm', index, final: false, delta })}\n`)
    piece(0, 'Hello')
    await vi.waitFor(() => expect(signals).toEqual(['writer']))
    expect(await text()).toEqual({ id: 'm', startedAt: '2027-01-15T08:00:00.000Z', text: 'Hello', final: false })
    piece(1, ' there')
    await vi.waitFor(() => expect(signals).toHaveLength(2))
    expect((await text()).text).toBe('Hello there')
    // A read is no change: it must not signal the next read.
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(signals).toHaveLength(2)
    removeSSEClient(client)
  })

  it('answers with the tools also when the text cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    writeState('noText', 'processing', { turn: { id: 'A', startedAt: '2026-12-23T10:00:00.000Z' } })
    mkdirSync(join(home, 'yaco', 'live-text', 'id-noText.jsonl'), { recursive: true })
    mkdirSync(join(home, 'yaco', 'running', 'noText'), { recursive: true })
    writeFileSync(join(home, 'yaco', 'running', 'noText', 'A.t1.json'), JSON.stringify({ id: 't1', startedAt: '' }))
    const { live } = await (await sessionRoutes.request('/noText/chat')).json()
    expect(live).toEqual({ turn: 'A', startedAt: '2026-12-23T10:00:00.000Z', tools: [{ id: 't1', startedAt: '' }] })
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('answers with the page also when the running tools cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    writeState('reader', 'processing', { turn: { id: 'A', startedAt: '2026-12-23T10:00:00.000Z' } })
    mkdirSync(join(home, 'yaco', 'running', 'reader', 'A.t1.json'), { recursive: true })
    const res = await sessionRoutes.request('/reader/chat')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ logId: 'id-reader', live: null })
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
    writeState('reader', 'idle')
  })

  it('returns an empty page for a session that has no log', async () => {
    writeState('fresh', 'starting')
    const res = await sessionRoutes.request('/fresh/chat')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ logId: null, items: [], start: 0, end: 0, context: {}, live: null })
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

  it('leaves a draft in the input box, but not in a dialog', async () => {
    writeState('worker', 'idle')
    expect((await post('/worker/send', { text: 'a.ts:3', draft: true })).status).toBe(200)
    expect(recorded('yaco.argv')).toBe('agent\nsend\nworker\n--stdin\n--draft\n--json\n')
    writeState('worker', 'blocked', { blockReason: 'permission' })
    expect((await post('/worker/send', { text: 'a.ts:3', draft: true })).status).toBe(409)
    expect((await post('/worker/send', { text: 'a.ts:3', draft: true, images: ['a.png'] })).status).toBe(400)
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

  it('gives the paths of the images, also without text', async () => {
    writeState('worker', 'idle')
    const dir = join(home, 'yaco', 'uploads')
    mkdirSync(dir, { recursive: true })
    const names = ['0', '1'].map(n => `${n.repeat(8)}-0000-4000-8000-000000000000.png`)
    for (const name of names) writeFileSync(join(dir, name), 'x')
    expect((await post('/worker/send', { text: '', images: names })).status).toBe(200)
    expect(recorded('yaco.argv')).toBe(`agent\nsend\nworker\n--stdin\n--if-ready\n${names.map(name => `--image\n${join(dir, name)}\n`).join('')}--json\n`)
  })

  it.each([
    ['a path', ['../sessions/worker.json']],
    ['a deleted image', ['99999999-0000-4000-8000-000000000000.png']],
    ['no name', [5]],
    ['no list', 'x.png'],
    ['too many', Array(6).fill('11111111-0000-4000-8000-000000000000.png')],
  ])('rejects %s as images with 400, and sends nothing', async (_what, images) => {
    writeState('worker', 'idle')
    expect((await post('/worker/send', { text: 'look', images })).status).toBe(400)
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
    expect(recorded('tmux.argv')).toMatch(/^(capture-pane -p -e -t =worker:\n)+$/)
  })

  it.each([['', false], ['a queued message', true]])('looks one time at the input box (%j) when the log proves the end', async (text, inputHeld) => {
    writeState('worker', 'processing')
    writeFileSync(join(calls, 'proved'), '')
    writeFileSync(join(calls, 'screen'), claudeBox(text))
    expect(await (await post('/worker/interrupt')).json()).toEqual({ inputHeld })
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

describe('POST /continue-stopped', () => {
  it('gives the names to the CLI in one call', async () => {
    const res = await post('/continue-stopped', { sessions: ['one', 'two'] })
    expect(res.status).toBe(200)
    expect(recorded('yaco.argv')).toBe('agent\ncontinue\none\ntwo\n--json\n')
  })

  it.each([[undefined], [[]], [['--all']], ['one']])('refuses %j', async (sessions) => {
    expect((await post('/continue-stopped', { sessions })).status).toBe(400)
    expect(recorded('yaco.argv')).toBeNull()
  })
})

describe('GET /:handle/menu', () => {
  const get = async () => (await sessionRoutes.request('/worker/menu')).json()
  const MENU = '▔▔▔▔▔\n  Usage\n\n  ←/→ to switch · esc to close'

  it('says that a menu is open, and if Escape closes it', async () => {
    writeState('worker', 'idle')
    writeFileSync(join(calls, 'screen'), MENU)
    expect(await get()).toEqual({ menu: { closes: true } })
    writeFileSync(join(calls, 'screen'), MENU.replace('close', 'go back'))
    expect(await get()).toEqual({ menu: { closes: false } })
    writeFileSync(join(calls, 'screen'), GHOST)
    expect(await get()).toEqual({ menu: null })
  })

  it('leaves a session that waits for an answer to its card', async () => {
    writeState('worker', 'blocked')
    writeFileSync(join(calls, 'screen'), MENU)
    expect(await get()).toEqual({ menu: null })
    expect(recorded('tmux.argv')).toBeNull()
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

describe('GET /:handle/prompt and POST /:handle/answer', () => {
  const fixtures = join(import.meta.dirname, '../../../../../cli/test/fixtures')
  const questions = (JSON.parse(readFileSync(join(fixtures, 'prompt-hooks/claude-three.json'), 'utf-8')) as { questions: unknown[] }).questions
  const show = (name: string) => writeFileSync(join(calls, 'screen'), readFileSync(join(fixtures, `screens/dialog/${name}.ansi`)))
  const get = async (handle = 'worker') => {
    const res = await sessionRoutes.request(`/${handle}/prompt`)
    return { status: res.status, body: await res.json() }
  }
  const writeFiles = (extra: object = {}, results: object[] = []) => {
    const dir = join(home, 'yaco', 'prompts', 'worker')
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, '_main.json'), JSON.stringify({
      id: 'p1', session: new Date(0).toISOString(), at: new Date().toISOString(), tool: 'AskUserQuestion', input: { questions },
      cwd: CWD, call: 'c', toolUseId: 't', open: true, ...extra,
    }))
    writeFileSync(join(dir, '_results.json'), JSON.stringify(results))
  }
  beforeEach(() => {
    writeState('worker', 'blocked', { blockReason: 'question' })
    writeFiles()
  })

  it('returns the question that the screen shows', async () => {
    show('claude-three-1-narrow')
    expect(await get()).toEqual({ status: 200, body: { prompt: { id: 'p1', questions, answerable: true } } })
    expect(recorded('tmux.argv')).toBe('capture-pane -p -e -t =worker:\n')
  })

  it.each([
    ['a question that has an answer', 'claude-three-2-narrow', {}, [], 'began to answer'],
    ['another dialog', 'claude-perm-bash', {}, [], 'does not show this question'],
    ['a prompt of an earlier session', 'claude-three-1-narrow', { session: 'old' }, [], 'does not know'],
    ['a prompt for Terminal only', 'claude-three-1-narrow', { terminalOnly: true }, [], 'not certain'],
    ['an answer that is not confirmed', 'claude-three-1-narrow', {}, [{ id: 'p1', answers: [], state: 'unknown' }], 'Not confirmed'],
  ])('%s is not answerable', async (_, screen, extra, results, reason) => {
    show(screen)
    writeFiles(extra, results)
    expect((await get()).body).toEqual({ prompt: expect.objectContaining({ answerable: false, reason: expect.stringContaining(reason) }) })
  })

  it('returns the permission request that the screen shows', async () => {
    const { tool, input, cwd } = (JSON.parse(readFileSync(join(fixtures, 'prompt-hooks/permissions.json'), 'utf-8')) as
      Record<string, { tool: string; input: { command: string }; cwd: string }>)['claude-perm-lines']!
    writeFiles({ tool, input, cwd })
    show('claude-perm-lines-narrow')
    expect((await get()).body).toEqual({ prompt: {
      id: 'p1', permission: { kind: 'command', command: input.command }, cwd, answerable: true,
      note: "A variable in this command can't be checked before it runs",
    } })
    show('claude-perm-long-narrow')
    expect((await get()).body).toEqual({ prompt: expect.objectContaining({ answerable: false, reason: expect.stringContaining('hides a part') }) })
  })

  it('returns the plan that the screen shows', async () => {
    const input = (JSON.parse(readFileSync(join(fixtures, 'prompt-hooks/claude-plans.json'), 'utf-8')) as Record<string, { plan: string; planFilePath: string }>).long!
    writeFiles({ tool: 'ExitPlanMode', input })
    show('claude-plan-long-narrow')
    const permission = { kind: 'plan', plan: input.plan, path: input.planFilePath }
    expect((await get()).body).toEqual({ prompt: { id: 'p1', permission, otherApproval: { row: 'Yes, and use auto mode', label: 'Use auto mode' }, cwd: CWD, answerable: true } })
    show('claude-plan-text-narrow')
    expect((await get()).body).toEqual({ prompt: expect.objectContaining({ permission, answerable: false, reason: expect.stringContaining('began to answer') }) })
  })

  it('is null and spawns nothing when the session is not blocked; 404 and 500 as for the others', async () => {
    writeState('worker', 'processing')
    expect(await get()).toEqual({ status: 200, body: { prompt: null } })
    expect(recorded('tmux.argv')).toBeNull()
    expect((await get('ghost')).status).toBe(404)
    writeState('worker', 'blocked')
    expect((await get()).status).toBe(500)
  })

  it('gives the answer to the CLI, and nothing else', async () => {
    const answers = [{ options: [1], text: '-x' }]
    const res = await post('/worker/answer', { id: 'p1', answers, other: 1 })
    expect(res.status).toBe(200)
    expect(recorded('yaco.argv')).toBe('agent\nanswer\nworker\n--stdin\n--json\n')
    expect(JSON.parse(recorded('yaco.stdin')!)).toEqual({ id: 'p1', answers })
    await post('/worker/answer', { id: 'p2', decision: 'deny', text: 'why' })
    expect(JSON.parse(recorded('yaco.stdin')!)).toEqual({ id: 'p2', decision: 'deny', text: 'why' })
    await post('/worker/answer', { id: 'p3', decision: 'allow', row: 'Yes' })
    expect(JSON.parse(recorded('yaco.stdin')!)).toEqual({ id: 'p3', decision: 'allow', row: 'Yes' })
    await post('/worker/answer', { id: 'p4', show: true })
    expect(JSON.parse(recorded('yaco.stdin')!)).toEqual({ id: 'p4', show: true })
  })

  it.each([
    ['CONFLICT', '{}', 409, {}],
    ['CONFLICT', '{"partial":true}', 409, { partial: true }],
    ['LOCK', '{}', 409, {}],
    ['INTERNAL', '{"unknown":true}', 500, { unknown: true }],
    ['USAGE', '{}', 400, {}],
  ])('%s %s is a %i', async (code, details, status, extra) => {
    writeFileSync(join(calls, 'error'), `{"ok":false,"error":{"code":"${code}","message":"why","details":${details}}}`)
    const res = await post('/worker/answer', { id: 'p1', answers: [] })
    expect(res.status).toBe(status)
    expect(await res.json()).toEqual({ error: 'why', ...extra })
  })

  it('answers 404 for an unknown session and 400 without a body', async () => {
    expect((await post('/ghost/answer', { id: 'p1', answers: [] })).status).toBe(404)
    expect((await post('/worker/answer', 'x')).status).toBe(400)
  })
})

describe('GET /:handle/composer and /:handle/files', () => {
  const get = async (path: string) => {
    const res = await sessionRoutes.request(path)
    return { status: res.status, body: await res.json() }
  }

  it.each([['claude', '.claude', '/'], ['codex', '.agents', '$']])('reads both from the folder of a %s session', async (provider, folder, skillPrefix) => {
    const cwd = join(home, `repo-${provider}`, 'app')
    mkdirSync(join(cwd, folder, 'skills', 'review'), { recursive: true })
    writeFileSync(join(cwd, folder, 'skills', 'review', 'SKILL.md'), '---\ndescription: Look at the diff\n---\n')
    mkdirSync(join(cwd, 'src'))
    writeFileSync(join(cwd, 'src', '计划.md'), '')
    writeFileSync(join(cwd, 'src', 'a\\b'), '')
    writeFileSync(join(cwd, '..', 'outside.md'), '')
    execFileSync('git', ['init', '-q'], { cwd: join(cwd, '..') })
    writeState('worker', 'idle', { provider, sessionPath: cwd })

    const composer = await get('/worker/composer')
    expect(composer).toMatchObject({ status: 200, body: { skillPrefix, skills: [{ name: 'review', description: 'Look at the diff' }] } })
    expect(composer.body.commands.map((command: { name: string }) => command.name)).toContain('compact')

    const files = await get('/worker/files')
    expect(files.status).toBe(200)
    expect(files.body).toContainEqual({ name: '计划.md', path: 'src/计划.md', type: 'file' })
    expect(files.body).toContainEqual({ name: 'a\\b', path: 'src/a\\b', type: 'file' })
    expect(files.body).toContainEqual({ name: 'src', path: 'src', type: 'dir' })
    expect(JSON.stringify(files.body)).not.toContain('outside')
  })

  it.each(['composer', 'files'])('%s answers 404 for an unknown session and 400 for a bad name', async (route) => {
    expect((await get(`/ghost/${route}`)).status).toBe(404)
    expect((await get(`/bad%2Fname/${route}`)).status).toBe(400)
  })
})

it('GET /:handle/mode: what the footer of Claude says, and no look at Codex', async () => {
  const mode = async () => (await sessionRoutes.request('/worker/mode')).json()
  writeState('worker', 'idle')
  writeFileSync(join(calls, 'screen'), `${claudeBox('')}\n  ⏸ plan mode on (shift+tab to cycle)`)
  expect(await mode()).toEqual({ mode: { text: 'plan mode on', tone: 'plan' } })
  writeState('worker', 'idle', { provider: 'codex' })
  rmSync(join(calls, 'tmux.argv'))
  expect(await mode()).toEqual({})
  expect(recorded('tmux.argv')).toBeNull()
})

describe('the model of a session', () => {
  it('reads the choices', async () => {
    writeState('worker', 'idle')
    expect((await sessionRoutes.request('/worker/models')).status).toBe(200)
    expect(recorded('yaco.argv')).toBe('agent\nmodel\nworker\n--json\n')
  })
  it('sets the model and the effort', async () => {
    writeState('worker', 'idle')
    expect((await post('/worker/model', { model: 'Opus 5.6', effort: 'high' })).status).toBe(200)
    expect(recorded('yaco.argv')).toBe('agent\nmodel\nworker\n--set\nOpus 5.6\n--effort\nhigh\n--json\n')
  })
  it.each([{ model: 'Opus 5.6' }, { model: 1, effort: 'high' }, 'null'])('refuses %j', async (body) => {
    writeState('worker', 'idle')
    expect((await post('/worker/model', body)).status).toBe(400)
    expect(recorded('yaco.argv')).toBeNull()
  })
  it('answers 409 with the reason of a refusal, and 404 for an unknown session', async () => {
    writeState('worker', 'idle')
    writeFileSync(join(calls, 'typed'), '')
    const res = await post('/worker/model', { model: 'Opus 5.6', effort: 'high' })
    expect([res.status, await res.json()]).toEqual([409, { error: 'the box holds text' }])
    expect((await post('/ghost/model', { model: 'a', effort: 'b' })).status).toBe(404)
  })
})
