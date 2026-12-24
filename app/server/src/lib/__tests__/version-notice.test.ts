import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { versionNotice } from '../version-notice'

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'yaco-version-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

/** The notice for an app that runs `running`, with `app` and `yaco` installed as npm does it. */
function notice(running: string, app: string, yaco: string): Promise<string | null> {
  const cli = join(root, 'lib', 'yaco-cli')
  mkdirSync(join(cli, 'bin'), { recursive: true })
  writeFileSync(join(cli, 'package.json'), JSON.stringify({ name: 'yaco-cli', version: yaco }))
  writeFileSync(join(cli, 'bin', 'yaco.mjs'), '')
  symlinkSync(join(cli, 'bin', 'yaco.mjs'), join(root, 'yaco'))
  writeFileSync(join(root, 'app.json'), JSON.stringify({ name: 'yaco-app', version: app }))
  return versionNotice(join(root, 'yaco'), running, join(root, 'app.json'))
}

it.each([
  ['0.2.0', '0.2.0', '0.2.0', null],
  ['0.9.0', '0.9.0', '0.10.0', 'The app (0.9.0) is older than yaco (0.10.0). Update yaco-app and restart it.'],
  ['0.10.0', '0.10.0', '0.9.0', 'yaco (0.9.0) is older than the app (0.10.0). Update yaco-cli and run `yaco install`.'],
  ['0.2.0-beta.1', '0.2.0-beta.1', '0.2.0', 'The app (0.2.0-beta.1) is older than yaco (0.2.0). Update yaco-app and restart it.'],
  ['0.1.0', '0.2.0', '0.2.0', 'The app still runs 0.1.0, and 0.2.0 is installed. Restart yaco-app.'],
])('running %s, installed app %s and yaco %s', async (running, app, yaco, expected) => {
  expect(await notice(running, app, yaco)).toBe(expected)
})

it('says nothing about a yaco that it does not know, and nothing while npm replaces the app', async () => {
  await notice('0.2.0', '0.2.0', '0.3.0')
  writeFileSync(join(root, 'wrapper'), '')
  for (const yaco of ['yaco', join(root, 'wrapper')]) expect(await versionNotice(yaco, '0.2.0', join(root, 'app.json'))).toBeNull()
  expect(await versionNotice(join(root, 'yaco'), '0.2.0', join(root, 'none.json'))).toBeNull()
})

it('gives no notice for this checkout', async () => {
  expect(await versionNotice(join(import.meta.dirname, '../../../../../cli/bin/yaco.mjs'))).toBeNull()
})
