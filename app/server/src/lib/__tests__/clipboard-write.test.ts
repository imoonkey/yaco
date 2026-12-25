import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { writeImageToClipboard } from '../clipboard-write'

let dir: string

const xclip = (body: string) => {
  writeFileSync(join(dir, 'xclip'), `#!/bin/bash\n${body}\n`)
  chmodSync(join(dir, 'xclip'), 0o755)
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'yaco-xclip-'))
  vi.stubEnv('PATH', `${dir}${delimiter}${process.env.PATH}`)
  vi.stubEnv('DISPLAY', ':99')
  vi.stubEnv('XAUTHORITY', join(dir, 'cookie'))
})
afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

it('gives up when the display does not answer', async () => {
  xclip('exec sleep 20')
  await expect(writeImageToClipboard('image/png', Buffer.alloc(10))).rejects.toThrow('no answer')
}, 10_000)

it('reports the end of an xclip that does not take the image', async () => {
  xclip('echo "no display" >&2; exit 1')
  await expect(writeImageToClipboard('image/png', Buffer.alloc(5_000_000))).rejects.toThrow('xclip exited 1: no display')
})
