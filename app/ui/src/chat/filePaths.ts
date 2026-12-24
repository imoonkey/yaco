// Text of an agent that names a file → the places where that file can be, in the checkout.
// Pure. Nothing asks the disk: a click finds out if the file exists.

/** Where the files of a session are. Absolute. */
export interface ChatPlace {
  /** The open checkout. No file outside of it opens. */
  root: string
  /** The folder of the session. */
  folder: string
}

export interface FileRef {
  /** As the agent wrote it. */
  name: string
  /** Absolute: where the agent worked then. Absent when nobody knows. */
  folder?: string
  line?: number
}

/** `src/a.ts`, `/r/a.ts`, `a.ts:12`, `a.ts:12:3`, `a.ts#L12`. A space or a colon in the
 *  path itself is not allowed, so prose, commands and `https:` do not match. */
const FILE_TEXT = /^([^\s:#?*|<>"'`$={}(),;\\]+)(?::(\d+)(?:[-:]\d+)?|#L(\d+)(?:-L?\d+)?)?$/
const EXTENSION = /[^/]\.[A-Za-z][A-Za-z0-9]{0,9}$/
/** Without a folder, `session.status` looks like a file too, so only these count. */
const KNOWN_EXTENSION = /.\.(tsx?|jsx?|[cm]js|py|ipynb|rs|go|java|kt|swift|rb|php|cc?|cpp|hh?|hpp|cs|sh|bash|zsh|sql|html?|s?css|json[cl]?|ya?ml|toml|ini|lock|xml|csv|tsv|mdx?|txt|log|pdf|png|jpe?g|gif|svg|webp|mp4)$/i

/** Join and resolve `.` and `..`, or null above the root. */
function resolve(folder: string, path: string): string | null {
  const parts: string[] = []
  for (const part of (path.startsWith('/') ? path : `${folder}/${path}`).split('/')) {
    if (part === '' || part === '.') continue
    if (part !== '..') parts.push(part)
    else if (parts.pop() === undefined) return null
  }
  return `/${parts.join('/')}`
}

const contains = (folder: string, path: string): boolean => path === folder || path.startsWith(`${folder}/`)

/** `folder` of a chat item, which is relative to that of the session. */
export const folderIn = (place: ChatPlace, folder: string | null = '.'): string | undefined =>
  (folder === null ? undefined : resolve(place.folder, folder) ?? place.folder)

/** `folder` and its parents, up to `root`; none when it is outside. */
function upTo(root: string, folder: string): string[] {
  if (!contains(root, folder)) return []
  return folder === root ? [root] : [folder, ...upTo(root, folder.slice(0, folder.lastIndexOf('/')))]
}

/** The files that `name` can mean, the best first: from where the agent worked, then from
 *  the parents of that folder, then the same for the folder of the session. */
export function candidates({ root, folder: session }: ChatPlace, { name, folder = session }: FileRef): string[] {
  if (/^[a-z][a-z0-9+.-]*:/i.test(name)) return []
  const paths = [...upTo(root, folder), ...upTo(root, session)].map(from => resolve(from, name))
  return [...new Set(paths)].filter((path): path is string => path !== null && path !== root && contains(root, path))
}

/** Those of `files` (absolute) whose path ends as `name` does, the closest to its folder
 *  first. An absolute name has none: it says where the file is. */
export function matches({ root, folder: session }: ChatPlace, { name, folder = session }: FileRef, files: string[]): string[] {
  if (name.startsWith('/')) return []
  const end = resolve('/', name.replace(/^(\.\.?\/)+/, ''))
  /** How many folders up from `folder` until `path` is below. */
  const distance = (path: string) => upTo(root, folder).findIndex(up => contains(up, path))
  return files.filter(path => end !== null && contains(root, path) && path.endsWith(end))
    .sort((a, b) => distance(a) - distance(b) || a.length - b.length || (a < b ? -1 : 1))
}

/** The file that `text` names, written in `folder`. */
export function fileRef(place: ChatPlace, folder: string | undefined, text: string): FileRef | null {
  const match = FILE_TEXT.exec(text)
  if (!match) return null
  const [, name, colonLine, hashLine] = match
  if (!(name!.includes('/') ? EXTENSION : KNOWN_EXTENSION).test(name!)) return null
  const line = colonLine ?? hashLine
  const file: FileRef = { name: name!, folder, ...(line !== undefined && { line: Number(line) }) }
  return candidates(place, file).length > 0 ? file : null
}

/** The checkout of `folder`: the deepest of `roots` around it. A worktree can lie inside
 *  the primary checkout. */
export function checkoutOf(folder: string, roots: string[]): string | null {
  return roots.filter(root => contains(root, folder)).sort((a, b) => b.length - a.length)[0] ?? null
}
