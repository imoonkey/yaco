import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setChannelEnabled } from '../enabled'
import { createBindingStore } from '../state'

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'yaco-bindings-'))
  vi.stubEnv('YACO_HOME', home)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(home, { recursive: true, force: true })
})

function damaged(folder: string, name: string): () => string[] {
  const dir = join(home, folder)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, name), '{"cut": ')
  return () => readdirSync(dir).filter((f) => f.startsWith(`${name}.damaged-`)).map((f) => readFileSync(join(dir, f), 'utf-8'))
}

it('a write of a binding keeps the text of a damaged file', async () => {
  const kept = damaged('channels/wechat', 'state.json')
  await createBindingStore('wechat').addSession('me', { project: 'p', session: 's', boundAt: '2026-01-01' })
  expect(kept()).toEqual(['{"cut": '])
  expect(await createBindingStore('wechat').getActive('me')).toMatchObject({ session: 's' })
})

it('a switch of a channel does too', () => {
  const kept = damaged('channels', 'enabled.json')
  setChannelEnabled('wechat', true)
  expect(kept()).toEqual(['{"cut": '])
})
