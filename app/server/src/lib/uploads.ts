// The images that chat messages attach: private files that an agent reads once, when the
// message is sent, and that are deleted after a day.
import { randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { uploadsDir } from 'yaco-cli/core/paths'
import { UPLOAD_TTL_MS } from './constants'

/** The types that both agents take. The agents know a type by the extension. */
const TYPES = {
  png: { mime: 'image/png', test: (b: Buffer) => b.subarray(0, 8).equals(Buffer.from('\x89PNG\r\n\x1a\n', 'latin1')) },
  jpg: { mime: 'image/jpeg', test: (b: Buffer) => b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) },
  gif: { mime: 'image/gif', test: (b: Buffer) => /^GIF8[79]a/.test(b.toString('latin1', 0, 6)) },
  webp: { mime: 'image/webp', test: (b: Buffer) => /^RIFF[^]{4}WEBP/.test(b.toString('latin1', 0, 12)) },
}
type Extension = keyof typeof TYPES
const EXTENSIONS = Object.keys(TYPES) as Extension[]

const NAME_RE = /^[0-9a-f-]{36}\.(png|jpg|gif|webp)$/

export const mimeOf = (name: string): string => TYPES[name.slice(name.lastIndexOf('.') + 1) as Extension].mime

/** Store an image under a new name. Null when its content is of no type that is taken. */
export async function saveUpload(bytes: Buffer): Promise<string | null> {
  const extension = EXTENSIONS.find(type => TYPES[type].test(bytes))
  if (!extension) return null
  const dir = uploadsDir()
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700)
  const name = `${randomUUID()}.${extension}`
  await writeFile(join(dir, name), bytes, { mode: 0o600, flag: 'wx' })
  return name
}

/** The path of a stored image, or null. `name` is input of a client. */
export async function findUpload(name: unknown): Promise<string | null> {
  if (typeof name !== 'string' || !NAME_RE.test(name)) return null
  const path = join(uploadsDir(), name)
  return lstat(path).then(info => (info.isFile() ? path : null), () => null)
}

/** Delete the images that are older than a day. */
export async function sweepUploads(now = Date.now()): Promise<void> {
  const dir = uploadsDir()
  const names = await readdir(dir).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return [] // Nothing was attached yet.
    throw e
  })
  for (const name of names.filter(name => NAME_RE.test(name))) {
    const { mtimeMs } = await lstat(join(dir, name))
    if (now - mtimeMs > UPLOAD_TTL_MS) await rm(join(dir, name), { force: true })
  }
}
