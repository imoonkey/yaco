import { closeSync, fstatSync, readdirSync, statSync, type Stats } from 'node:fs'
import * as nodePty from 'node-pty'
import type { Pty } from './pty-io'

/** Start a program in a PTY. On macOS, node-pty 1.1.0 also leaves the terminal device
 *  and an unused PTY open in this process; they are closed here. */
export function spawnPty(file: string, args: string[], options: nodePty.IPtyForkOptions): Pty {
  if (process.platform !== 'darwin') return nodePty.spawn(file, args, options)
  const before = openFds()
  let pty: nodePty.IPty | undefined
  try {
    pty = nodePty.spawn(file, args, options)
    return pty
  } finally {
    // node-pty has the member `fd`, its types do not.
    closeNewPtys(before, (pty as { fd?: number } | undefined)?.fd)
  }
}

/** Only node-pty opens PTYs in this process, and it does so on this thread: a PTY
 *  descriptor that is new after the spawn and is not `used` has no owner. */
function closeNewPtys(before: Map<number, Stats>, used: number | undefined): void {
  const ptyDrivers = ['/dev/ptmx', '/dev/ttys000']
    .flatMap(path => statSync(path, { throwIfNoEntry: false }) ?? []) // ttys000 exists while its terminal is open.
    .map(driver)
  for (const [fd, stats] of openFds()) {
    const old = before.get(fd)
    const isNew = old?.rdev !== stats.rdev || old.ino !== stats.ino
    if (fd !== used && isNew && stats.isCharacterDevice() && ptyDrivers.includes(driver(stats))) closeSync(fd)
  }
}

/** The major device number, in the format of macOS. */
function driver(stats: Stats): number {
  return stats.rdev >>> 24
}

function openFds(): Map<number, Stats> {
  const open = new Map<number, Stats>()
  for (const name of readdirSync('/dev/fd')) {
    try {
      open.set(Number(name), fstatSync(Number(name)))
    } catch (e) {
      // The descriptor of the directory listing itself, or a file that another thread closed.
      if ((e as NodeJS.ErrnoException).code !== 'EBADF') throw e
    }
  }
  return open
}
