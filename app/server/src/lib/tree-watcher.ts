import { lstatSync, statSync, watch, type FSWatcher, type Stats } from 'fs'
import { readdir } from 'fs/promises'
import { join } from 'path'
import chokidar from 'chokidar'

/** Directories read at the same time. The rest of the thread pool stays free for requests. */
const MAX_SCANS = 2
/** Wait between an event in a directory and the second look at its subdirectories. */
const RECHECK_MS = 1_000

export interface TreeWatcher {
  /** Settles when the first scan is complete. A later change is always reported. */
  ready: Promise<void>
  /** False when the root has no watch, or when another directory took its place. */
  isCurrent(): boolean
  close(): void
}

export interface TreeWatchOptions {
  /** True for a path that is not reported and, for a directory, not entered. It must also be
   *  true for each path below such a directory: FSEvents reports them one by one.
   *  `isDirectory` is absent when the type is not known, for example after a delete. */
  ignored(path: string, isDirectory?: boolean): boolean
  /** A path was created, changed or deleted. One change can give more than one call. */
  onChange(path: string): void
  /** Part of the tree has no watch. */
  onError(err: Error): void
}

interface Dir {
  path: string
  watcher: FSWatcher
  children: Map<string, Dir>
  recheck?: ReturnType<typeof setTimeout>
  closed: boolean
}

const errorCode = (err: unknown): string | undefined => (err as NodeJS.ErrnoException).code
/** The path went away, or this user cannot read it: there is nothing to watch. */
const isUnreadable = (err: unknown): boolean =>
  ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(errorCode(err) ?? '')

/** `true` directory, `false` other entry, `null` no entry. Symlinks are not followed.
 *  Synchronous, so that the results have the order of the events. */
function isDirectory(path: string): boolean | null {
  try {
    return lstatSync(path).isDirectory()
  } catch {
    return null
  }
}

/** The creation time is part of it: a new directory can get the inode number of the old one. */
function identity(root: string): string | null {
  const stat = statSync(root, { bigint: true, throwIfNoEntry: false })
  return stat ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}` : null
}

/** One inotify watch for each directory. The watch of a directory reports its files too, so
 *  files need no watch of their own. */
export function watchTreeByDirectory(root: string, options: TreeWatchOptions): TreeWatcher {
  const { ignored, onChange, onError } = options
  const rootIdentity = identity(root)
  const queue: { dir: Dir; report: boolean }[] = []
  let scans = 0
  let settled = false
  let limitReached = false
  let markReady!: () => void
  const ready = new Promise<void>(resolve => { markReady = resolve })

  function fail(err: unknown): void {
    if (isUnreadable(err)) return
    // The limit of inotify watches fails for each directory that is left: report it one time.
    if (errorCode(err) === 'ENOSPC') {
      if (limitReached) return
      limitReached = true
      onError(new Error('no inotify watch left, some folders do not refresh: raise fs.inotify.max_user_watches', { cause: err }))
      return
    }
    onError(err as Error)
  }

  /** Watch first, then read: an entry that comes between the two is seen by one of them.
   *  `report` is for a directory that appeared after the start: its entries are changes. */
  function open(path: string, report: boolean): Dir | null {
    let watcher: FSWatcher
    try {
      watcher = watch(path)
    } catch (err) {
      fail(err)
      return null
    }
    const dir: Dir = { path, watcher, children: new Map(), closed: false }
    watcher.on('change', (event, name) => onEvent(dir, event, String(name)))
    watcher.on('error', fail)
    queue.push({ dir, report })
    return dir
  }

  function closeDir(dir: Dir): void {
    dir.closed = true
    clearTimeout(dir.recheck)
    dir.watcher.close()
    for (const child of dir.children.values()) closeDir(child)
    dir.children.clear()
  }

  function onEvent(dir: Dir, event: string, name: string): void {
    if (dir.closed) return
    recheckLater(dir)
    const path = join(dir.path, name)
    if (event !== 'rename') {
      if (!ignored(path, dir.children.has(name))) onChange(path)
      return
    }
    // Created, deleted or moved: an old watch of this name is on an entry that is gone.
    const old = dir.children.get(name)
    if (old) {
      closeDir(old)
      dir.children.delete(name)
    }
    const directory = isDirectory(path)
    if (ignored(path, directory ?? (old ? true : undefined))) return
    if (directory) addChild(dir, name, true)
    onChange(path)
    pump()
  }

  /** Node does not tell when the event queue of the kernel was full and events are lost. So look again for
   *  subdirectories without a watch after the events of a directory. */
  function recheckLater(dir: Dir): void {
    dir.recheck ??= setTimeout(() => {
      dir.recheck = undefined
      queue.push({ dir, report: false })
      pump()
    }, RECHECK_MS).unref()
  }

  function addChild(dir: Dir, name: string, report: boolean): boolean {
    const child = open(join(dir.path, name), report)
    if (child) dir.children.set(name, child)
    return child !== null
  }

  async function scan(dir: Dir, report: boolean): Promise<void> {
    let entries
    try {
      entries = await readdir(dir.path, { withFileTypes: true })
    } catch (err) {
      return fail(err)
    }
    if (dir.closed) return
    for (const entry of entries) {
      const directory = entry.isDirectory()
      // A subdirectory that is found after the start is new.
      const isNew = report || (directory && settled)
      if (directory ? dir.children.has(entry.name) : !isNew) continue
      const path = join(dir.path, entry.name)
      if (ignored(path, directory)) continue
      // The entry can be a symlink by now, and a watch follows symlinks.
      const watched = directory && isDirectory(path) === true && addChild(dir, entry.name, isNew)
      if (report || (isNew && watched)) onChange(path)
    }
  }

  function pump(): void {
    while (scans < MAX_SCANS) {
      const next = queue.pop()
      if (!next) break
      if (next.dir.closed) continue
      scans++
      void scan(next.dir, next.report).catch(fail).finally(() => {
        scans--
        pump()
      })
    }
    if (scans > 0) return
    settled = true
    markReady()
  }

  const top = open(root, false)
  pump()
  return {
    ready,
    isCurrent: () => top !== null && identity(root) === rootIdentity,
    close: () => { if (top && !top.closed) closeDir(top) },
  }
}

/** chokidar: one FSEvents stream on macOS, but a watch for each file on Linux. */
export function watchTreeByChokidar(root: string, options: TreeWatchOptions): TreeWatcher {
  const { ignored, onChange, onError } = options
  const rootIdentity = identity(root)
  const watcher = chokidar.watch(root, {
    ignored: (path: string, stats?: Stats) => path !== root && ignored(path, stats?.isDirectory()),
    ignoreInitial: true,
    persistent: true,
    followSymlinks: false,
    ignorePermissionErrors: true,
  })
  watcher.on('all', (_event, path) => onChange(path))
  watcher.on('error', onError)
  return {
    ready: new Promise(resolve => { watcher.once('ready', () => resolve()) }),
    isCurrent: () => identity(root) === rootIdentity,
    close: () => { void watcher.close() },
  }
}

export const watchTree = process.platform === 'linux' ? watchTreeByDirectory : watchTreeByChokidar
