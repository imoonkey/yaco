import { afterEach, beforeEach, expect, it } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { makeSpawnHelperExecutable } from '../spawn-helper'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'yaco-spawn-helper-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('gives the prebuilt helper of this machine its executable bit', () => {
  const helper = join(dir, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper')
  mkdirSync(dirname(helper), { recursive: true })
  writeFileSync(helper, '')
  chmodSync(helper, 0o644)
  makeSpawnHelperExecutable(dir)
  expect(statSync(helper).mode & 0o777).toBe(0o755)
})

it('does nothing when node-pty has no helper', () => {
  expect(() => makeSpawnHelperExecutable(dir)).not.toThrow()
})
