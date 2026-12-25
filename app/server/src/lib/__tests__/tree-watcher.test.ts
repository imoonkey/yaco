import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join, relative, sep } from 'path'
import { setTimeout as sleep } from 'timers/promises'

const kernel = vi.hoisted(() => ({ watches: Infinity, dropsEvents: false, afterRead: null as (() => void) | null }))

vi.mock('fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('fs/promises')>()
  return {
    ...fs,
    readdir: async (path: string, options: { withFileTypes: true }) => {
      const entries = await fs.readdir(path, options)
      kernel.afterRead?.()
      kernel.afterRead = null
      return entries
    },
  }
})

vi.mock('fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('fs')>()
  return {
    ...fs,
    watch: (path: string) => {
      if (kernel.watches-- <= 0) throw Object.assign(new Error('no watch left'), { code: 'ENOSPC' })
      const watcher = fs.watch(path)
      const emit = watcher.emit.bind(watcher)
      watcher.emit = (event: string, ...args: unknown[]) => !kernel.dropsEvents && emit(event as 'change', ...args as [])
      return watcher
    },
  }
})

import { watchTree, watchTreeByChokidar, watchTreeByDirectory, type TreeWatcher } from '../tree-watcher'

let root: string
let watcher: TreeWatcher | undefined
let seen: Set<string>
let errors: Error[]

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'tree-watcher-')))
  kernel.watches = Infinity
  kernel.dropsEvents = false
  kernel.afterRead = null
  seen = new Set()
  errors = []
})

afterEach(() => {
  watcher?.close()
  rmSync(root, { recursive: true, force: true })
})

const at = (...parts: string[]): string => join(root, ...parts)

function write(path: string, content = 'x'): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

async function start(watchTree: typeof watchTreeByDirectory): Promise<void> {
  watcher = watchTree(root, {
    ignored: (path, isDirectory) => {
      const names = relative(root, path).split(sep)
      return names.includes('skip') || names.slice(0, isDirectory ? undefined : -1).includes('skip-dir')
    },
    onChange: path => seen.add(path),
    onError: err => errors.push(err),
  })
  await watcher.ready
}

async function reports(path: string, change: () => void): Promise<void> {
  seen.clear()
  change()
  await vi.waitFor(() => expect(seen).toContain(path), { timeout: 2000 })
}

describe('watchTree of this platform', () => {
  it('reports a created, changed, atomically replaced and deleted file', async () => {
    write(at('a/b/file'))
    await start(watchTree)
    expect(seen.size).toBe(0)

    await reports(at('a/b/new'), () => write(at('a/b/new')))
    await reports(at('a/b/file'), () => write(at('a/b/file'), 'longer'))
    for (const round of ['one', 'two']) {
      await reports(at('a/b/file'), () => {
        write(at('a/b/file.tmp'), round)
        renameSync(at('a/b/file.tmp'), at('a/b/file'))
      })
    }
    await reports(at('a/b/file'), () => rmSync(at('a/b/file')))
  })

  it('reports the files of new nested folders, and later writes there', async () => {
    await start(watchTree)
    await reports(at('x/y/z/file'), () => write(at('x/y/z/file')))
    await reports(at('x/y/z/later'), () => write(at('x/y/z/later')))
  })

})

describe.each([
  ['watchTree of this platform', watchTree],
  ['watchTreeByChokidar', watchTreeByChokidar],
])('%s', (_name, watchTree) => {
  it('does not enter an ignored folder', async () => {
    write(at('skip/deep/file'))
    write(at('skip-dir/file'))
    await start(watchTree)
    write(at('skip/deep/file'), 'changed')
    write(at('skip-dir/file'), 'changed')
    write(at('new/skip-dir/file'))
    await reports(at('last'), () => write(at('last')))
    expect([...seen].filter(path => /skip[^/]*\//.test(path))).toEqual([])
  })

  it('does not follow a symlink to a folder', async () => {
    write(at('skip/target/file'))
    symlinkSync(at('skip/target'), at('link'))
    await start(watchTree)
    write(at('skip/target/file'), 'changed')
    await reports(at('last'), () => write(at('last')))
    expect([...seen].filter(path => path.startsWith(at('link/')))).toEqual([])
  })

  it('is not current after the root is replaced', async () => {
    await start(watchTree)
    expect(watcher!.isCurrent()).toBe(true)
    rmSync(root, { recursive: true })
    mkdirSync(root)
    expect(watcher!.isCurrent()).toBe(false)
  })
})

describe.runIf(process.platform === 'linux')('watchTreeByDirectory', () => {
  it('is not current when the root got no watch', async () => {
    kernel.watches = 0
    await start(watchTreeByDirectory)
    expect(watcher!.isCurrent()).toBe(false)
    expect(watcher!.isComplete()).toBe(false)
  })

  it('does not follow a folder that becomes a symlink during the scan', async () => {
    write(at('skip/target/file'))
    mkdirSync(at('a'))
    kernel.afterRead = () => {
      rmSync(at('a'), { recursive: true })
      symlinkSync(at('skip/target'), at('a'))
    }
    kernel.dropsEvents = true
    await start(watchTreeByDirectory)
    kernel.dropsEvents = false
    write(at('skip/target/file'), 'changed')
    await reports(at('last'), () => write(at('last')))
    expect(seen).not.toContain(at('a/file'))
  })

  it('keeps the watch of a folder that is deleted and made again at once', async () => {
    write(at('a/b/file'))
    await start(watchTreeByDirectory)
    for (let round = 0; round < 5; round++) {
      rmSync(at('a'), { recursive: true })
      write(at('a/b/file'))
    }
    await reports(at('a/b/later'), () => write(at('a/b/later')))
  })

  it('reports a moved folder and its files at the new path only', async () => {
    write(at('from/sub/file'))
    mkdirSync(at('to'))
    await start(watchTreeByDirectory)
    await reports(at('to/moved'), () => renameSync(at('from'), at('to/moved')))
    await reports(at('to/moved/sub/file'), () => write(at('to/moved/sub/file'), 'changed'))
    expect([...seen].filter(path => path.startsWith(at('from')))).toEqual([])
  })

  it('finds the folders whose events were lost at the next event', async () => {
    await start(watchTreeByDirectory)
    kernel.dropsEvents = true
    write(at('a/b/file'))
    await sleep(100)
    kernel.dropsEvents = false
    await reports(at('a/b/file'), () => write(at('other')))
    await reports(at('a/b/later'), () => write(at('a/b/later')))
  })

  it('reports the watch limit one time and keeps the watches that it has', async () => {
    for (const name of ['a', 'b', 'c', 'd']) write(at(name, 'file'))
    kernel.watches = 2
    await start(watchTreeByDirectory)
    expect(errors.map(err => err.message)).toEqual([expect.stringContaining('max_user_watches')])
    expect(watcher!.isComplete()).toBe(false)
    await reports(at('file'), () => write(at('file')))
  })
})
