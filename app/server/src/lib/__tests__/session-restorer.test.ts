import { mkdtempSync, mkdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({ dir: '', run: vi.fn(), emitRefresh: vi.fn() }))
vi.mock('../constants', () => ({ get AGENT_SESSIONS_DIR() { return mock.dir } }))
vi.mock('../yaco-cli', () => ({ runYacoJson: mock.run }))
vi.mock('../notify', () => ({ emitRefresh: mock.emitRefresh }))

import { restoreIfLost } from '../session-restorer'

beforeEach(() => {
  mock.dir = mkdtempSync(join(tmpdir(), 'restorer-'))
  mock.run.mockReset().mockResolvedValue([])
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

const lose = () => { mkdirSync(join(mock.dir, '.lost')); writeFileSync(join(mock.dir, '.lost', 'id.json'), '{}') }

it.each([undefined, '', 'off', 'ON', '1'])('does nothing with YACO_AGENT_RESTORE=%s', async (value) => {
  vi.stubEnv('YACO_AGENT_RESTORE', value)
  lose()
  await restoreIfLost()
  expect(mock.run).not.toHaveBeenCalled()
})

it('runs the command only when something is lost, and one at a time', async () => {
  vi.stubEnv('YACO_AGENT_RESTORE', 'on')
  await restoreIfLost()
  expect(mock.run).not.toHaveBeenCalled()
  lose()
  let end = (_: unknown[]) => {}
  mock.run.mockReturnValue(new Promise((resolve) => { end = resolve }))
  const first = restoreIfLost()
  await vi.waitFor(() => expect(mock.run).toHaveBeenCalledWith(['agent', 'restore', '--auto', '--json'], expect.any(Number)))
  await restoreIfLost()
  expect(mock.run).toHaveBeenCalledTimes(1)
  end([{ handle: 'a', result: 'restored' }])
  await first
  expect(mock.emitRefresh).toHaveBeenCalledWith('sessions')
})

it('says once what waits, and goes on after an error', async () => {
  vi.stubEnv('YACO_AGENT_RESTORE', 'on')
  lose()
  mock.run.mockResolvedValue([{ handle: 'a', result: 'waits', reason: 'no memory' }])
  await restoreIfLost()
  await restoreIfLost()
  expect(console.log).toHaveBeenCalledTimes(1)
  mock.run.mockRejectedValueOnce(new Error('LOCK'))
  await restoreIfLost()
  expect(console.error).toHaveBeenCalledTimes(1)
  await restoreIfLost()
  expect(mock.run).toHaveBeenCalledTimes(4)
})
