/** The disk of a Mac ignores the case and the Unicode form of a name. Git reports the name in its
 * index, and the file tree shows the name on the disk. */

import { lstat, realpath, stat } from 'fs/promises'
import { dirname, join, relative } from 'path'
import { readGit } from './read-git'

const folded = (path: string): string => path.normalize('NFC').toLowerCase()

export const differOnlyInForm = (a: string, b: string): boolean => folded(a) === folded(b)

/** Of the nearest folder that is there. */
export const diskOf = (folder: string): Promise<number> => stat(folder).then(({ dev }) => dev, (err: NodeJS.ErrnoException) => {
  if (err.code !== 'ENOENT') throw err
  return diskOf(dirname(folder))
})

/** A path can be a folder with a slash at the end. A link and a file that is gone keep their name. */
export async function diskNames(cwd: string, paths: string[]): Promise<string[]> {
  if (process.platform !== 'darwin' || paths.length === 0) return paths
  const root = await realpath(cwd).catch(() => cwd)
  const names: string[] = []
  // One at a time: thousands of changes must not fill the few I/O threads.
  for (const path of paths) {
    const real = await realpath(join(root, path)).catch(() => null)
    const name = real === null ? path : relative(root, real) + (path.endsWith('/') ? '/' : '')
    names.push(differOnlyInForm(name, path) ? name : path)
  }
  return names
}

/** What git on a Mac makes of a path in its arguments. */
export const argumentName = (path: string): string => process.platform === 'darwin' ? path.normalize('NFC') : path

/** The name in the index of the file that is `path` on the disk, when it is another one. */
export async function indexName(cwd: string, path: string): Promise<string | null> {
  if (process.platform !== 'darwin') return null
  const { stdout } = await readGit(cwd, ['ls-files', '-z'])
  const name = stdout.split('\0').find((p) => p !== path && differOnlyInForm(p, path))
  if (!name) return null
  const [ours, theirs] = await Promise.all([path, name].map((p) => lstat(join(cwd, p)).catch(() => null)))
  return ours && ours.ino === theirs?.ino && ours.dev === theirs.dev ? name : null
}
