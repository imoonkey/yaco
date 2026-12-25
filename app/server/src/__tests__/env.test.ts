import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'

let root: string
let folder: string
let home: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'yaco-env-test-')))
  folder = join(root, 'repository')
  home = join(root, 'home')
  mkdirSync(folder)
  mkdirSync(home)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function load(env: NodeJS.ProcessEnv = {}) {
  const module = pathToFileURL(resolve(import.meta.dirname, '../lib/env.ts')).href
  const code = `await import(${JSON.stringify(module)}); console.log(JSON.stringify([process.env.YACO_PATH, process.env.GROQ_API_KEY, process.cwd(), process.env.YACO_HOME, process.env.YACO_UI_DIST]))`
  const { status, stdout, stderr } = spawnSync(process.execPath, ['--conditions=development', '--import', import.meta.resolve('tsx'), '--input-type=module', '-e', code], {
    cwd: folder, encoding: 'utf-8', env: { ...process.env, YACO_PATH: undefined, GROQ_API_KEY: undefined, YACO_HOME: home, ...env },
  })
  return { status, stderr, values: stdout ? JSON.parse(stdout) : null }
}

it('reads the settings of the state folder', () => {
  writeFileSync(join(home, '.env'), 'YACO_PATH=/opt/yaco\n')
  expect(load().values[0]).toBe('/opt/yaco')
})

it('takes no setting of the folder in which it starts', () => {
  writeFileSync(join(folder, '.env'), 'GROQ_API_KEY=of-the-repository\nPATH=/nowhere\n')
  const { status, values, stderr } = load()
  expect({ status, values: values.slice(0, 4) }).toEqual({ status: 0, values: [null, null, '/', home] })
  expect(stderr).toContain('Move GROQ_API_KEY to')
})

it('ends with a clear error when that folder has settings of the server', () => {
  writeFileSync(join(folder, '.env'), 'YACO_PATH=./tool\nexport WORKFLOW_PORT=1\nOTHER=1\n')
  const { status, stderr } = load()
  expect(status).toBe(1)
  expect(stderr).toContain(`${join(folder, '.env')} is not read. Move YACO_PATH, WORKFLOW_PORT to ${join(home, '.env')}`)
  expect(load({ YACO_PATH: '/opt/yaco', WORKFLOW_PORT: '2' }).status).toBe(0)
})

it('does not lose the owner of a channel', () => {
  writeFileSync(join(folder, '.env'), 'WECHAT_CONVERSATION_WHITELIST=wxid_owner\n')
  expect(load()).toMatchObject({ status: 1, stderr: expect.stringContaining('Move WECHAT_CONVERSATION_WHITELIST') })
})

it('keeps paths that are relative to the start folder, and a program of PATH', () => {
  const { values } = load({ YACO_HOME: '../home', YACO_UI_DIST: './ui', YACO_PATH: 'yaco' })
  expect(values).toEqual(['yaco', null, '/', home, join(folder, 'ui')])
})
