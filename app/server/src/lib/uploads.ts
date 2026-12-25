import { randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { uploadsDir } from 'yaco-cli/core/paths'
import { FILE_TTL_MS, UPLOAD_TTL_MS } from './constants'

const TYPES = {
  png: { mime: 'image/png', test: (b: Buffer) => b.subarray(0, 8).equals(Buffer.from('\x89PNG\r\n\x1a\n', 'latin1')) },
  jpg: { mime: 'image/jpeg', test: (b: Buffer) => b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) },
  gif: { mime: 'image/gif', test: (b: Buffer) => /^GIF8[79]a/.test(b.toString('latin1', 0, 6)) },
  webp: { mime: 'image/webp', test: (b: Buffer) => /^RIFF[^]{4}WEBP/.test(b.toString('latin1', 0, 12)) },
}
type Extension = keyof typeof TYPES
const EXTENSIONS = Object.keys(TYPES) as Extension[]

const FILES = 'files'
const FOLDER_RE = /^[0-9a-f-]{36}$/
const NAME_RE = /^[0-9a-f-]{36}\.(png|jpg|gif|webp)$/

export const mimeOf = (name: string): string => TYPES[name.slice(name.lastIndexOf('.') + 1) as Extension].mime

const extensionOf = (bytes: Buffer) => EXTENSIONS.find(type => TYPES[type].test(bytes))

/** By its content. Null for all that is no picture of these types. */
export function imageMime(bytes: Buffer): string | null {
  const extension = extensionOf(bytes)
  return extension ? TYPES[extension].mime : null
}

/** All of the file, or none of it. */
async function writeNew(path: string, bytes: Buffer): Promise<void> {
  try {
    await writeFile(path, bytes, { mode: 0o600, flag: 'wx' })
  } catch (e) {
    await rm(path, { force: true })
    throw e
  }
}

export async function saveUpload(bytes: Buffer): Promise<string | null> {
  const extension = extensionOf(bytes)
  if (!extension) return null
  const dir = uploadsDir()
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700)
  const name = `${randomUUID()}.${extension}`
  await writeNew(join(dir, name), bytes)
  return name
}

const MAX_NAME_BYTES = 200

function firstBytes(text: string, max: number): string {
  let cut = ''
  for (const char of text) {
    if (Buffer.byteLength(cut + char) > max) break
    cut += char
  }
  return cut
}

/** Only what needs no quotes in a message or a shell. */
function plainName(name: string): string {
  const plain = basename(name).replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[.-]+/, '')
  const extension = extname(plain)
  const end = firstBytes(extension, 20)
  return `${firstBytes(plain.slice(0, plain.length - extension.length), MAX_NAME_BYTES - Buffer.byteLength(end))}${end}` || 'file'
}

/** Any file: the agent gets its path, and reads it itself. `name` is input of a client. */
export async function saveFile(name: string, bytes: Buffer): Promise<string> {
  const dir = join(uploadsDir(), FILES, randomUUID())
  await mkdir(join(uploadsDir(), FILES), { recursive: true, mode: 0o700 })
  if (!(await lstat(join(uploadsDir(), FILES))).isDirectory()) throw new Error('the folder of the uploads is a link')
  await mkdir(dir, { mode: 0o700 })
  await chmod(uploadsDir(), 0o700)
  const path = join(dir, plainName(name))
  await writeNew(path, bytes)
  return path
}

/** `name` is input of a client. */
export async function findUpload(name: unknown): Promise<string | null> {
  if (typeof name !== 'string' || !NAME_RE.test(name)) return null
  const path = join(uploadsDir(), name)
  return lstat(path).then(info => (info.isFile() ? path : null), () => null)
}

export async function sweepUploads(now = Date.now()): Promise<void> {
  await sweep(uploadsDir(), NAME_RE, now - UPLOAD_TTL_MS)
  await sweep(join(uploadsDir(), FILES), FOLDER_RE, now - FILE_TTL_MS)
}

async function sweep(dir: string, made: RegExp, before: number): Promise<void> {
  const info = await lstat(dir).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return null // Nothing was attached yet.
    throw e
  })
  if (!info?.isDirectory()) return // Not through a link of the user.
  const names = await readdir(dir)
  for (const name of names.filter(name => made.test(name))) {
    const { mtimeMs } = await lstat(join(dir, name))
    if (mtimeMs < before) await rm(join(dir, name), { recursive: true, force: true })
  }
}
