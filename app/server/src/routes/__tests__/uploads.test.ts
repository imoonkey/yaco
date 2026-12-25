/** Uploads: what is taken, how it is stored, and when it goes. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FILE_TTL_MS, UPLOAD_MAX_BYTES, UPLOAD_TTL_MS } from '../../lib/constants'
import { sweepUploads } from '../../lib/uploads'
import { uploadRoutes } from '../uploads'

const disk = vi.hoisted(() => ({ isFull: false }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return {
    ...fs,
    writeFile: async (...args: Parameters<typeof fs.writeFile>) => {
      if (!disk.isFull) return fs.writeFile(...args)
      await fs.writeFile(args[0], '', args[2])
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
    },
  }
})

const originalHome = process.env.YACO_HOME
let home: string
const dir = () => join(home, 'uploads')

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)])
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])
const post = (body: Buffer | string, type = 'application/octet-stream') =>
  uploadRoutes.request('/', { method: 'POST', headers: { 'content-type': type }, body: body as BodyInit })
const upload = async (bytes: Buffer) => (await (await post(bytes)).json() as { name: string }).name

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'yaco-app-uploads-'))
  process.env.YACO_HOME = home
})
beforeEach(() => rmSync(dir(), { recursive: true, force: true }))
afterAll(() => {
  if (originalHome === undefined) delete process.env.YACO_HOME
  else process.env.YACO_HOME = originalHome
  rmSync(home, { recursive: true, force: true })
})

describe('POST /', () => {
  it.each([
    ['png', 'image/png', PNG],
    ['jpg', 'image/jpeg', JPEG],
    ['gif', 'image/gif', Buffer.from('GIF89a\0\0')],
    ['webp', 'image/webp', Buffer.from('RIFF\x01\n\0\0WEBPVP8 ', 'latin1')],
  ])('stores a %s by its content, for the owner only, and gives it back', async (extension, mime, bytes) => {
    const name = await upload(bytes)
    expect(name).toMatch(new RegExp(`^[0-9a-f-]{36}\\.${extension}$`))
    expect(statSync(join(dir(), name)).mode & 0o777).toBe(0o600)
    expect(statSync(dir()).mode & 0o777).toBe(0o700)
    const res = await uploadRoutes.request(`/${name}`)
    expect(res.headers.get('content-type')).toBe(mime)
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true)
  })

  it.each([
    ['text', Buffer.from('hello')],
    ['SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['HEIC', Buffer.from('\0\0\0\x18ftypheic', 'latin1')],
    ['nothing', Buffer.alloc(0)],
  ])('refuses %s with 415 and stores nothing', async (_what, bytes) => {
    expect((await post(bytes)).status).toBe(415)
    expect(existsSync(dir())).toBe(false)
  })

  it('says that the disk is full, and leaves no empty file', async () => {
    disk.isFull = true
    vi.spyOn(console, 'error').mockImplementationOnce(() => {})
    const answer = await post(PNG)
    disk.isFull = false
    expect([answer.status, await answer.json()]).toEqual([500, { error: 'the disk of the server is full' }])
    expect(readdirSync(dir())).toEqual([])
  })

  it('refuses a content type that a page of another origin can send without a preflight', async () => {
    expect((await post(PNG, 'text/plain')).status).toBe(415)
    expect(existsSync(dir())).toBe(false)
  })

  it('takes the largest size and refuses one byte more with 413', async () => {
    expect((await post(Buffer.concat([PNG, Buffer.alloc(UPLOAD_MAX_BYTES - PNG.length)]))).status).toBe(200)
    expect((await post(Buffer.concat([PNG, Buffer.alloc(UPLOAD_MAX_BYTES - PNG.length + 1)]))).status).toBe(413)
    expect(readdirSync(dir())).toHaveLength(1)
  })
})

it('gives nothing outside of the uploads', async () => {
  writeFileSync(join(home, 'secret.png'), 'x')
  await upload(PNG)
  const link = '11111111-0000-4000-8000-000000000000.png'
  symlinkSync(join(home, 'secret.png'), join(dir(), link))
  for (const name of [link, '..%2Fsecret.png', 'secret.png', '%2Fetc%2Fpasswd']) {
    expect((await uploadRoutes.request(`/${name}`)).status).toBe(404)
  }
})

it('deletes images after a day, and no other file', async () => {
  await sweepUploads() // Without the folder it does nothing.
  const [old, fresh] = [await upload(PNG), await upload(JPEG)]
  writeFileSync(join(dir(), 'notes.txt'), 'mine')
  symlinkSync('/gone', join(dir(), '11111111-0000-4000-8000-000000000000.png')) // It does not stop the others.
  const past = (Date.now() - UPLOAD_TTL_MS - 60_000) / 1000
  for (const name of [old, 'notes.txt']) utimesSync(join(dir(), name), past, past)
  await sweepUploads()
  expect(readdirSync(dir()).filter(name => !name.startsWith('11111111')).sort()).toEqual([fresh, 'notes.txt'].sort())
  expect(readFileSync(join(dir(), fresh)).equals(JPEG)).toBe(true)
})

describe('POST /files', () => {
  const postFile = (name: string, body: Buffer | string = 'a,b') =>
    uploadRoutes.request(`/files?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: body as BodyInit })
  const save = async (name: string) => (await (await postFile(name)).json() as { path: string }).path

  it('stores any file below its own name, for the owner only, and gives the path', async () => {
    const path = await save('报告 v2.csv')
    expect(path.startsWith(join(dir(), 'files/'))).toBe(true)
    expect(path.endsWith('/报告-v2.csv')).toBe(true)
    expect(readFileSync(path, 'utf-8')).toBe('a,b')
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(await save('报告 v2.csv')).not.toBe(path)
  })

  it.each([
    ['../../etc/passwd', 'passwd'], ['a\\b.txt', 'a-b.txt'], ['.env', 'env'], ['..', 'file'], ['', 'file'], ['a"$(x)`\n.md', 'a-x-.md'], [`${'x'.repeat(300)}.pdf`, `${'x'.repeat(196)}.pdf`], [`${'报'.repeat(90)}.txt`, `${'报'.repeat(65)}.txt`],
  ])('makes a plain name of %j', async (name, plain) => {
    const path = await save(name)
    expect(path.split('/').at(-1)).toBe(plain)
    expect(path.startsWith(join(dir(), 'files/'))).toBe(true)
  })

  it('leaves nothing of a file on a full disk', async () => {
    disk.isFull = true
    vi.spyOn(console, 'error').mockImplementationOnce(() => {})
    const answer = await postFile('a.csv')
    disk.isFull = false
    expect([answer.status, await answer.json()]).toEqual([500, { error: 'the disk of the server is full' }])
    expect(readdirSync(dir(), { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())).toEqual([])
  })

  it('refuses a large file, an empty one, and a type without a preflight', async () => {
    expect((await postFile('a', Buffer.alloc(UPLOAD_MAX_BYTES + 1))).status).toBe(413)
    expect((await postFile('a', '')).status).toBe(400)
    expect((await uploadRoutes.request('/files?name=a', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'x' })).status).toBe(415)
  })

  it('stores and deletes nothing through a link', async () => {
    const elsewhere = mkdtempSync(join(tmpdir(), 'yaco-app-link-'))
    try {
      await upload(PNG)
      symlinkSync(elsewhere, join(dir(), 'files'))
      expect((await postFile('a.txt')).status).toBe(500)
      expect(readdirSync(elsewhere)).toEqual([])
    } finally {
      rmSync(elsewhere, { recursive: true, force: true })
    }
  })

  it('is deleted after a week', async () => {
    const [old, fresh] = [await save('old.txt'), await save('fresh.txt')]
    const past = (Date.now() - FILE_TTL_MS - 60_000) / 1000
    utimesSync(join(old, '..'), past, past)
    await sweepUploads()
    expect([existsSync(old), existsSync(fresh)]).toEqual([false, true])
  })
})
