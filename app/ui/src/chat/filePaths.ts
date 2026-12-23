// Text of an agent that names a file → the file, if it is in the folder of the session.
// Pure. Nothing asks the disk: a click finds out if the file exists.

export interface FileRef {
  /** Absolute. */
  path: string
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

/** `path` as seen from `folder`, absolute, or null when it is not a file below it. */
export function fileIn(folder: string, path: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(path)) return null
  const full = resolve(folder, path)
  return full !== null && full !== folder && contains(folder, full) ? full : null
}

/** The file that `text` names. */
export function fileRef(folder: string, text: string): FileRef | null {
  const match = FILE_TEXT.exec(text)
  if (!match) return null
  const [, name, colonLine, hashLine] = match
  if (!(name!.includes('/') ? EXTENSION : KNOWN_EXTENSION).test(name!)) return null
  const path = fileIn(folder, name!)
  if (path === null) return null
  const line = colonLine ?? hashLine
  return line === undefined ? { path } : { path, line: Number(line) }
}

/** The checkout of `folder`: the deepest of `roots` around it. A worktree can lie inside
 *  the primary checkout. */
export function checkoutOf(folder: string, roots: string[]): string | null {
  return roots.filter(root => contains(root, folder)).sort((a, b) => b.length - a.length)[0] ?? null
}
