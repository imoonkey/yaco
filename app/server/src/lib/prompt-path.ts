const MAX_CHARS = 256

/** Undefined when there is none, null when it is not acceptable. `allowed` keeps text out of the
 * prompt that could change it: no control character, no backslash, no colon. */
export function promptFilePath(value: unknown, allowed: RegExp): string | null | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') return null
  const path = value.trim()
  if (path === '') return undefined
  const isSafe = path.length <= MAX_CHARS && allowed.test(path) && path.split('/').every((part) => !['', '.', '..'].includes(part))
  return isSafe ? path : null
}
