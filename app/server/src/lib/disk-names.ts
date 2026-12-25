/** The disk of a Mac ignores the case and the Unicode form of a name. Git reports the name in its
 * index, and the file tree shows the name on the disk. */

import { lstat, realpath } from 'fs/promises'
import { join, relative } from 'path'
import { readGit } from './read-git'

const folded = (path: string): string => path.normalize('NFC').toLowerCase()

export const differOnlyInForm = (a: string, b: string): boolean => folded(a) === folded(b)

/** `path` can be a folder with a slash at the end. A link and a file that is gone keep their name. */
export async function diskName(root: string, path: string): Promise<string> {
  if (process.platform !== 'darwin') return path
  try {
    const real = relative(await realpath(root), await realpath(join(root, path))) + (path.endsWith('/') ? '/' : '')
    return differOnlyInForm(real, path) ? real : path
  } catch {
    return path
  }
}

/** The name in the index of the file that is `path` on the disk, when it is another one. */
export async function indexName(cwd: string, path: string): Promise<string | null> {
  if (process.platform !== 'darwin') return null
  const { stdout } = await readGit(cwd, ['ls-files', '-z'])
  const name = stdout.split('\0').find((p) => p !== path && differOnlyInForm(p, path))
  if (!name) return null
  const [ours, theirs] = await Promise.all([path, name].map((p) => lstat(join(cwd, p)).catch(() => null)))
  return ours && ours.ino === theirs?.ino && ours.dev === theirs.dev ? name : null
}
