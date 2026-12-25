const MAX_CHARS = 256

/** Undefined when there is none, null when it is not acceptable. `allowed` must match the whole path
 * (^...$) and take no control character, backslash or colon: they could change the prompt. */
export function promptFilePath(value: unknown, allowed: RegExp): string | null | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') return null
  const path = value.trim()
  if (path === '') return undefined
  const isSafe = path.length <= MAX_CHARS && allowed.test(path) && path.split('/').every((part) => !['', '.', '..'].includes(part))
  return isSafe ? path : null
}
