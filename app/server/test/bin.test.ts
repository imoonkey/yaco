import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'

const SERVER_DIR = join(import.meta.dirname, '..')
const MANIFEST = JSON.parse(readFileSync(join(SERVER_DIR, 'package.json'), 'utf-8'))
let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'yaco-app-bin-'))
  cpSync(join(SERVER_DIR, 'bin'), join(dir, 'bin'), { recursive: true })
  cpSync(join(SERVER_DIR, 'package.json'), join(dir, 'package.json'))
  mkdirSync(join(dir, 'dist'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function run(bundle: string, args: string[] = [], nodeArgs: string[] = []) {
  writeFileSync(join(dir, 'dist/yaco-app.mjs'), bundle)
  return spawnSync(process.execPath, [...nodeArgs, join(dir, 'bin/yaco-app.mjs'), ...args], { encoding: 'utf-8' })
}

it('starts the bundle only without an argument', () => {
  const bundle = 'console.log("started")'
  expect(run(bundle).stdout).toBe('started\n')
  expect(run(bundle, ['--version']).stdout).toBe(`${MANIFEST.version}\n`)
  expect(run(bundle, ['--help']).stdout).toMatch(/^yaco-app: .*WORKFLOW_PORT/s)
  expect(run(bundle, ['--port'])).toMatchObject({ status: 2, stdout: '' })
})

it('says how to install again when node-pty is not compiled, and hides no other error', () => {
  const missing = run('throw new Error("Failed to load native module: pty.node, checked: build/Release")')
  expect(missing.status).toBe(3)
  expect(missing.stderr).toContain('npm install -g --allow-scripts=node-pty yaco-cli yaco-app')
  expect(run('throw new Error("other")').stderr).toContain('Error: other')
})

it('refuses each Node below the one of the manifest', () => {
  const [major, minor] = MANIFEST.engines.node.match(/^>=(\d+)\.(\d+)\.0$/).slice(1).map(Number)
  const on = (version: string) => {
    const preload = join(dir, 'version.cjs')
    writeFileSync(preload, `Object.defineProperty(process.versions, 'node', { value: '${version}' })`)
    return run('console.log("started")', [], ['--require', preload])
  }
  expect(on(`${major}.${minor - 1}.9`)).toMatchObject({ status: 3, stderr: expect.stringContaining(`found ${major}.${minor - 1}.9`) })
  expect(on(`${major - 2}.99.0`).status).toBe(3)
  expect(on(`${major}.${minor}.0`).stdout).toBe('started\n')
  expect(on(`${major + 1}.0.0`).stdout).toBe('started\n')
})
