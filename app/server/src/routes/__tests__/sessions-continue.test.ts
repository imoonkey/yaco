/** The route that continues a session in a new one. Real state files and provider logs
 *  under a temporary HOME; `yaco` is a stub that records its arguments and writes the state
 *  file that a start waits for. */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const originalEnv = { ...process.env }
let home: string
let cwd: string
let argv: string
let sessionRoutes: typeof import('../sessions').sessionRoutes
let lib: typeof import('../../lib/session-continue')

type Provider = 'claude' | 'codex'
const at = '2026-12-23T09:00:00.000Z'
const claude = (n: number, role: 'user' | 'assistant', text: string, parent = n - 1) => ({
  type: role, uuid: `u${n}`, parentUuid: parent < 0 ? null : `u${parent}`, isSidechain: false, timestamp: at, cwd,
  message: { role, content: role === 'user' ? text : [{ type: 'text', text }] },
})
const codex = (n: number, role: 'user' | 'assistant', text: string) => ({
  timestamp: at, type: 'event_msg',
  payload: {
    type: 'item_completed', thread_id: 't', turn_id: `turn-${n}`,
    item: { id: `i${n}`, ...(role === 'user' ? { type: 'UserMessage', content: [{ type: 'text', text }] } : { type: 'AgentMessage', content: [{ type: 'Text', text }], phase: 'final_answer' }) },
  },
})

function seed(handle: string, provider: Provider, records: object[] | null, extra: object = {}): string {
  const id = `id-${handle}`
  writeFileSync(join(home, 'yaco', 'sessions', `${handle}.json`), JSON.stringify({
    handle, provider, sessionPath: cwd, sessionId: id, pid: 1, status: 'idle', createdAt: new Date(0).toISOString(), ...extra,
  }))
  const log = provider === 'claude'
    ? join(home, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9-]/g, '-'), `${id}.jsonl`)
    : join(home, '.codex', 'sessions', '2026', '12', '23', `rollout-2026-12-23T09-00-00-${id}.jsonl`)
  if (records) {
    mkdirSync(dirname(log), { recursive: true })
    writeFileSync(log, records.map(record => `${JSON.stringify(record)}\n`).join(''))
  }
  return log
}

const post = (handle: string, body: object = { provider: 'codex' }) => sessionRoutes.request(`/${handle}/continue`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})
/** The arguments of the start: agent, start, <provider>, --json, <prompt>. */
const started = () => readFileSync(argv, 'utf-8').split('\0')
async function promptOf(handle: string): Promise<string> {
  expect((await post(handle)).status).toBe(200)
  return started()[4]!
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'yaco-continue-'))
  cwd = join(home, 'repo')
  argv = join(home, 'argv')
  const yaco = join(home, 'yaco-stub')
  mkdirSync(join(home, 'yaco', 'sessions'), { recursive: true })
  mkdirSync(cwd)
  writeFileSync(yaco, `#!/usr/bin/env bash
printf '%s\\0' "$@" > '${argv}'
while [ "$1" != -n ]; do [ "$1" = start ] && provider="$2"; shift; done
handle="$2"
printf '{"handle":"%s","provider":"%s","sessionPath":"%s","sessionId":"","pid":1,"status":"starting","createdAt":"%s"}' \\
  "$handle" "$provider" "$PWD" "$(date -u +%FT%TZ)" > '${home}/yaco/sessions/'"$handle.json"
`)
  chmodSync(yaco, 0o755)
  process.env.HOME = home
  process.env.YACO_HOME = join(home, 'yaco')
  process.env.YACO_PATH = yaco
  delete process.env.CLAUDE_CONFIG_DIR
  delete process.env.CODEX_HOME
  ;({ sessionRoutes } = await import('../sessions'))
  lib = await import('../../lib/session-continue')
})
beforeEach(() => rmSync(argv, { force: true }))
afterAll(() => {
  process.env = originalEnv
  rmSync(home, { recursive: true, force: true })
})

describe('POST /:handle/continue', () => {
  it.each([['claude', claude, 'codex'], ['codex', codex, 'claude']] as const)('continues a %s session', async (provider, record, next) => {
    const log = seed(`old-${provider}`, provider, [record(0, 'user', 'first'), record(1, 'assistant', 'done one'), record(2, 'user', "it's\nthe last"), record(3, 'assistant', 'the last answer')])
    const res = await post(`old-${provider}`, { provider: next })
    expect(res.status).toBe(200)
    expect((await res.json()).name).toMatch(new RegExp(`^${next}-`))
    expect(started().slice(0, 4)).toEqual(['agent', 'start', next, '--json'])
    const prompt = started()[4]!
    expect(prompt.startsWith(`Continue the work of the agent session "old-${provider}" (${provider}).`)).toBe(true)
    expect(prompt).toContain(`Transcript: ${log} `)
    expect(prompt).toContain(`Folder: ${cwd}\n`)
    expect(prompt).toContain("> it's\n> the last\n")
    expect(prompt).toContain('> the last answer\n')
    expect(prompt).not.toContain('done one')
    expect(prompt).not.toContain('still at work')
  })

  it('tells the new agent that the old one is still at work', async () => {
    seed('busy', 'claude', [claude(0, 'user', 'go')], { status: 'processing' })
    expect(await promptOf('busy')).toContain('Ask me before you change files.')
  })

  it('does not quote a prompt that a rewind left', async () => {
    seed('rewound', 'claude', [
      claude(0, 'user', 'keep this'), claude(1, 'assistant', 'kept answer'),
      claude(2, 'user', 'wrong way'), claude(3, 'assistant', 'wrong answer'),
      claude(4, 'user', 'right way', 1),
    ])
    const prompt = await promptOf('rewound')
    expect(prompt).toContain('> right way')
    expect(prompt).toContain('> kept answer')
    expect(prompt).not.toContain('wrong')
  })

  it('goes back some pages for the last prompt, and leaves it out when that is too far', async () => {
    const answers = (count: number) => Array.from({ length: count }, (_, n) => claude(n + 1, 'assistant', `answer ${n}`))
    seed('near', 'claude', [claude(0, 'user', 'long ago'), ...answers(200)])
    expect(await promptOf('near')).toContain('> long ago')
    seed('far', 'claude', [claude(0, 'user', 'long ago'), ...answers(400)])
    const far = await promptOf('far')
    expect(far).not.toContain('Last user prompt')
    expect(far).toContain('> answer 399')
  })

  it('refuses a body that is not marked as JSON: a page of another origin could send it', async () => {
    seed('plain', 'claude', [claude(0, 'user', 'go')])
    const res = await sessionRoutes.request('/plain/continue', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"provider":"codex"}' })
    expect(res.status).toBe(415)
    expect(existsSync(argv)).toBe(false)
  })

  it('refuses what it cannot continue, and starts nothing', async () => {
    seed('empty', 'claude', null)
    seed('homeless', 'claude', [claude(0, 'user', 'go')], { sessionPath: join(home, 'gone') })
    expect((await post('nobody')).status).toBe(404)
    expect((await post('empty')).status).toBe(409)
    expect((await post('homeless')).status).toBe(409)
    expect((await post('empty', {})).status).toBe(400)
    expect(existsSync(argv)).toBe(false)
  })
})

describe('the size of the prompt', () => {
  const quoted = (text: string) => Buffer.byteLength(`'${text.replaceAll("'", "'\\''")}'`)

  it.each([['ASCII', 'a'], ['Chinese', '中'], ['quotes', "'"], ['new lines', 'x\n'], ['emoji', '😀']])('cuts a block of %s by its bytes in the command', (_name, unit) => {
    const block = lib.quoteBlock(unit.repeat(20_000))
    expect(quoted(block)).toBeLessThanOrEqual(lib.QUOTE_MAX_BYTES + 10)
    expect(quoted(block)).toBeGreaterThan(lib.QUOTE_MAX_BYTES - 10)
    expect(block.endsWith('…')).toBe(true)
    expect(block).not.toContain('\ufffd')
  })

  it('keeps a short text whole, without control characters', () => {
    expect(lib.quoteBlock(' a\n\x1b[1mb\x00 ')).toBe('> a\n> [1mb')
  })

  it('stays far below the 16 KB of a tmux command', async () => {
    seed('huge', 'claude', [claude(0, 'user', "'".repeat(20_000)), claude(1, 'assistant', '中'.repeat(20_000))], { status: 'processing' })
    expect(quoted(await promptOf('huge'))).toBeLessThan(8000)
  })
})
