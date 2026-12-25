import { randomUUID } from 'crypto'
import type { Stats } from 'fs'
import { lstat, mkdir, open, realpath, rename, rm, stat } from 'fs/promises'
import { homedir } from 'os'
import { basename, dirname, isAbsolute, join, parse, relative } from 'path'
import { differOnlyInForm, diskOf } from './disk-names'

export interface Trashed {
  from: string
  to: string
  /** The `.trashinfo` of Linux: where the file manager puts it back. */
  info: string | null
  entry: string
}

/** For the Undo of the page. Lost with the server; the file is still in the trash then. */
const undoable = new Map<string, Trashed>()
const MAX_UNDOABLE = 10_000

/** A disk gives the inode of a deleted file to the next new one, so the time of its birth is in it too. */
export const entryId = (entry: Stats): string =>
  `${entry.isDirectory() ? 'folder' : 'file'}:${entry.dev}:${entry.ino}:${entry.birthtimeMs}`

const isMissing = (err: NodeJS.ErrnoException): boolean => {
  if (err.code !== 'ENOENT') throw err
  return true
}

const topOfDisk = async (folder: string, dev: number): Promise<string> => {
  const parent = dirname(folder)
  return parent === folder || (await stat(parent)).dev !== dev ? folder : topOfDisk(parent, dev)
}

/** Others can write at the top of a disk: a link or a folder of another user is no trash. */
async function ownFolder(path: string): Promise<string> {
  await mkdir(path, { mode: 0o700 }).catch((err: NodeJS.ErrnoException) => { if (err.code !== 'EEXIST') throw err })
  const info = await lstat(path)
  if (!info.isDirectory() || info.uid !== process.getuid!()) throw new Error(`${path} is not a folder of this user`)
  return path
}

interface Trash { files: string; info?: string; nameOf: (file: string) => string }

/** On the disk of the file, so that a delete is one rename. A service on a Mac cannot list `~/.Trash`. */
async function macTrash(folder: string, dev: number): Promise<Trash> {
  const home = join(homedir(), '.Trash')
  const files = await diskOf(home) === dev ? home : join(await topOfDisk(folder, dev), '.Trashes', String(process.getuid!()))
  return { files: await ownFolder(files), nameOf: file => file }
}

/** https://specifications.freedesktop.org/trash-spec/latest/ */
async function desktopTrash(folder: string, dev: number): Promise<Trash> {
  const data = process.env.XDG_DATA_HOME
  let root = join(data && isAbsolute(data) ? data : join(homedir(), '.local/share'), 'Trash')
  let nameOf = (file: string) => file
  if (await diskOf(root) !== dev) {
    const top = await topOfDisk(folder, dev)
    const shared = await lstat(join(top, '.Trash')).catch(() => null)
    const isSticky = shared?.isDirectory() && (shared.mode & 0o1000) !== 0
    root = await ownFolder(join(top, isSticky ? `.Trash/${process.getuid!()}` : `.Trash-${process.getuid!()}`))
    nameOf = file => relative(top, file)
  }
  const [files, info] = [join(root, 'files'), join(root, 'info')]
  for (const path of [files, info]) await mkdir(path, { recursive: true, mode: 0o700 })
  return { files, info, nameOf }
}

/** False when the name is taken. */
async function writeNew(path: string, text: string): Promise<boolean> {
  const file = await open(path, 'wx', 0o600).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'EEXIST') throw err
    return null
  })
  if (!file) return false
  try {
    await file.writeFile(text)
  } catch (err) {
    await rm(path, { force: true })
    throw err
  } finally {
    await file.close()
  }
  return true
}

/** Before a new entry takes the free place `to`: an older one that was there has no Undo any more. The disk says if `x` is also `X`. */
async function forgetGone(to: string): Promise<void> {
  for (const [id, item] of undoable) {
    if (differOnlyInForm(item.to, to) && await lstat(item.to).then(() => false, isMissing)) undoable.delete(id)
  }
}

const localTime = (now = new Date()): string =>
  new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 19)

/** The id is for `trashedItem`. Throws, and changes nothing, when one rename cannot do it. */
export async function moveToTrash(path: string): Promise<string> {
  const from = join(await realpath(dirname(path)), basename(path))
  const entry = entryId(await lstat(from))
  const folder = dirname(from)
  const { dev } = await stat(folder)
  const trash = await (process.platform === 'darwin' ? macTrash : desktopTrash)(folder, dev)
  const text = `[Trash Info]\nPath=${trash.nameOf(from).split('/').map(encodeURIComponent).join('/')}\nDeletionDate=${localTime()}\n`
  const file = basename(from)
  // The information has a longer name, and 255 bytes is the limit of a disk. Files shows the name in `Path`.
  const { name, ext, base } = parse(trash.info && Buffer.byteLength(file) > 240 ? randomUUID() : file)
  for (let n = 1; ; n++) {
    const label = n === 1 ? base : `${name}.${n}${ext}`
    const to = join(trash.files, label)
    const info = trash.info ? join(trash.info, `${label}.trashinfo`) : null
    if (info && !await writeNew(info, text)) continue
    let isMoved = false
    try {
      if (await lstat(to).then(() => false, isMissing)) {
        await forgetGone(to)
        await rename(from, to)
        isMoved = true
      }
    } finally {
      if (info && !isMoved) await rm(info, { force: true })
    }
    if (!isMoved) continue
    const id = randomUUID()
    undoable.set(id, { from, to, info, entry })
    if (undoable.size > MAX_UNDOABLE) undoable.delete(undoable.keys().next().value!)
    return id
  }
}

/** Null when the trash was emptied, also when it has another file with that name now. */
export async function trashedItem(id: string): Promise<Trashed | null> {
  const item = undoable.get(id)
  const now = item && await lstat(item.to).catch(() => null)
  return now && entryId(now) === item.entry ? item : null
}

export async function forgetTrashed(id: string): Promise<void> {
  const info = undoable.get(id)?.info
  undoable.delete(id)
  if (info) await rm(info, { force: true })
}
