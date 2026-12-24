const MAX_CHARS = 256

/** The repo-relative path that a prompt names: undefined when there is none, null when it is
 *  not acceptable. `allowed` matches a whole path of the characters that cannot inject prompt
 *  text; it must not have a control character, a backslash or a colon. */
export function promptFilePath(value: unknown, allowed: RegExp): string | null | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') return null
  const path = value.trim()
  if (path === '') return undefined
  const isSafe = path.length <= MAX_CHARS && allowed.test(path) && path.split('/').every((part) => !['', '.', '..'].includes(part))
  return isSafe ? path : null
}
