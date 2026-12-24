/** Which session `startAgentSession` returns when the CLI gives the name a suffix. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const paths = vi.hoisted(() => ({ dir: '' }))
vi.mock('../constants', async (original) => ({
  ...await original<typeof import('../constants')>(),
  get AGENT_SESSIONS_DIR() { return join(paths.dir, 'sessions') },
  get YACO_PATH() { return join(paths.dir, 'yaco') },
}))

import { startAgentSession } from '../agent'

const state = (handle: string, cwd: string) =>
  JSON.stringify({ handle, provider: 'claude', sessionPath: cwd, pid: 1, sessionId: '', status: 'idle', createdAt: new Date().toISOString() })

beforeAll(() => {
  paths.dir = mkdtempSync(join(tmpdir(), 'yaco-agent-start-'))
  mkdirSync(join(paths.dir, 'sessions'))
})
afterAll(() => rmSync(paths.dir, { recursive: true, force: true }))

it('returns the new session, not an older one with the same name', async () => {
  const cwd = paths.dir
  writeFileSync(join(cwd, 'sessions', 'triage.json'), state('triage', cwd))
  writeFileSync(join(cwd, 'yaco'), `#!/bin/sh\nsleep 4\necho '${state('triage-2', cwd)}' > '${cwd}/sessions/triage-2.json'\n`)
  chmodSync(join(cwd, 'yaco'), 0o755)
  expect((await startAgentSession('claude', 'triage', cwd, 'look')).handle).toBe('triage-2')
}, 15_000)
