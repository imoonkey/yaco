/** What a failing `yaco … --json` spawn surfaces to a route: the envelope of the CLI, or a
 *  tail that is not one. */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { EventEmitter } from 'node:events'
import { Readable, Writable } from 'node:stream'

const child = vi.hoisted(() => ({ stderr: '', code: 1, env: {} as NodeJS.ProcessEnv }))

vi.mock('node:child_process', () => ({ spawn: makeSpawn() }))
vi.mock('child_process', () => ({ spawn: makeSpawn() }))

function makeSpawn() {
  return (_command: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => {
    child.env = options.env
    const proc = new EventEmitter() as EventEmitter & {
      stdin: Writable
      stdout: Readable
      stderr: Readable
      kill: () => void
    }
    proc.stdin = new Writable({ write: (_chunk, _encoding, done) => done() })
    proc.stdout = Readable.from([])
    proc.stderr = Readable.from([child.stderr])
    proc.kill = () => {}
    // After the streams have drained, so the handler sees the whole tail.
    setImmediate(() => setImmediate(() => proc.emit('close', child.code)))
    return proc
  }
}

vi.mock('../session-names', () => ({ validateSessionName: () => {} }))
vi.mock('../ssh-auth', () => ({ buildChildProcessEnv: () => ({}) }))
vi.mock('../constants', () => ({
  YACO_AGENT_COMMAND_TIMEOUT_MS: 5_000,
  YACO_AGENT_SEND_IMAGE_TIMEOUT_MS: 21_000,
  YACO_AGENT_SEND_TIMEOUT_MS: 30_000,
  YACO_AGENT_STATUS_TIMEOUT_MS: 10_000,
  AGENT_SESSIONS_DIR: '/tmp/yaco-failure-envelope-sessions',
  YACO_PATH: 'yaco',
}))

import { answerAgentSession, sendToSession } from '../agent'

describe('a failing `yaco … --json` spawn', () => {
  beforeEach(() => {
    child.code = 1
  })

  it('surfaces the CLI error code and message, not the opaque exit line', async () => {
    child.stderr = JSON.stringify({
      ok: false,
      error: { code: 'NOT_FOUND', message: 'no live session named "ghost"' },
    })
    await expect(sendToSession('ghost', 'hi')).rejects.toThrow(
      'yaco agent send failed [NOT_FOUND]: no live session named "ghost"',
    )
  })

  it.each([
    ['sends', () => sendToSession('h', 'hi')],
    ['answers', () => answerAgentSession('h', { id: 'p', decision: 'allow' })],
  ])('says that the user %s, not the agent that started the server', async (_what, call) => {
    vi.stubEnv('YACO_AGENT_HANDLE', 'w-1')
    vi.stubEnv('CLAUDE_CODE_SESSION_ID', 'w-1')
    child.env = {}
    child.stderr = ''
    await expect(call()).rejects.toThrow()
    vi.unstubAllEnvs()
    expect(child.env.YACO_AGENT_SPAWNED_BY).toBe('user:web')
  })

  it('defaults a code-less envelope to INTERNAL', async () => {
    child.stderr = JSON.stringify({ ok: false, error: { message: 'boom' } })
    await expect(sendToSession('h', 'hi')).rejects.toThrow('yaco agent send failed [INTERNAL]: boom')
  })

  it('keeps the raw rejection when the tail is not a failure envelope', async () => {
    child.stderr = 'Segmentation fault'
    await expect(sendToSession('h', 'hi')).rejects.toThrow(/exit 1: Segmentation fault/)
  })
})
