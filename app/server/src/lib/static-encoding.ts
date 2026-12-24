/** Three deliberate differences from RFC 9110 §12.4.2. -> See: `static-encoding` in
 * doc/main/app/backend/libs.md */

type Encoding = 'br' | 'gzip' | 'identity'

interface ParsedEntry {
  coding: string
  q: number
}

interface AvailableSiblings {
  br: boolean
  gz: boolean
}

export function pickEncoding(
  acceptEncoding: string | null | undefined,
  available: AvailableSiblings,
): Encoding {
  const entries = parseAcceptEncoding(acceptEncoding ?? '')

  const candidates: Array<{ coding: Encoding; q: number; rank: number }> = []

  if (available.br) {
    const q = effectiveQ('br', entries)
    if (q > 0) candidates.push({ coding: 'br', q, rank: 2 })
  }
  if (available.gz) {
    const q = effectiveQ('gzip', entries)
    if (q > 0) candidates.push({ coding: 'gzip', q, rank: 1 })
  }
  const identityQ = effectiveQ('identity', entries)
  if (identityQ > 0) candidates.push({ coding: 'identity', q: identityQ, rank: 0 })

  if (candidates.length === 0) return 'identity'

  candidates.sort((a, b) => (b.q !== a.q ? b.q - a.q : b.rank - a.rank))
  return candidates[0].coding
}

interface HeadersLike {
  get(name: string): string | null
  set(name: string, value: string): void
}

export function appendVary(headers: HeadersLike, field: string): void {
  const existing = headers.get('Vary')

  if (existing === null || existing.trim() === '') {
    headers.set('Vary', field)
    return
  }

  const parts = existing
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0)

  if (parts.some((p) => p === '*') || field === '*') {
    headers.set('Vary', '*')
    return
  }

  const lowerField = field.toLowerCase()
  if (parts.some((p) => p.toLowerCase() === lowerField)) {
    headers.set('Vary', parts.join(', '))
    return
  }

  headers.set('Vary', [...parts, field].join(', '))
}

function parseAcceptEncoding(header: string): ParsedEntry[] {
  const entries: ParsedEntry[] = []
  for (const raw of header.split(',')) {
    const trimmed = raw.trim()
    if (trimmed.length === 0) continue

    const parts = trimmed.split(';').map((p) => p.trim())
    const coding = parts[0].toLowerCase()
    if (coding.length === 0) continue

    let q = 1
    let malformed = false
    for (let i = 1; i < parts.length; i++) {
      const param = parts[i]
      const eq = param.indexOf('=')
      if (eq < 0) continue
      const name = param.slice(0, eq).trim().toLowerCase()
      if (name !== 'q') continue
      const value = param.slice(eq + 1).trim()
      const parsed = parseQValue(value)
      if (parsed === null) {
        malformed = true
        break
      }
      q = parsed
    }
    if (malformed) continue
    entries.push({ coding, q })
  }
  return entries
}

/** Null drops the entry; a number outside [0, 1] is clamped. */
function parseQValue(v: string): number | null {
  if (v.length === 0) return null
  const n = Number(v)
  if (!Number.isFinite(n)) return null
  if (n < 0) return 0
  if (n > 1) return 1
  return n
}

function effectiveQ(coding: Encoding, entries: ParsedEntry[]): number {
  const explicit = entries.find((e) => e.coding === coding)
  if (explicit) return explicit.q
  const star = entries.find((e) => e.coding === '*')
  if (star) return star.q
  // The RFC gives an unlisted identity q=1, which would win over `gzip;q=0.5`. With `identity;q=0`,
  // an unlisted br or gzip is accepted, where the RFC says 406.
  if (coding === 'identity') return 0
  const identityForbidden = entries.some((e) => e.coding === 'identity' && e.q === 0)
  return identityForbidden ? 1 : 0
}
