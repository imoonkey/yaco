import { isIP } from 'node:net'

// A leading dot allows the names below a domain, not the domain itself.
const DEFAULT_ALLOWED_HOSTNAMES = ['localhost', '::1', '.local']

const parseList = (value: string | undefined): string[] =>
  (value ?? '').split(',').map(s => s.trim()).filter(Boolean)

// A bare `.` would match every hostname that ends with the DNS root dot (`evil.example.`).
const isUsableEntry = (entry: string): boolean =>
  !entry.startsWith('.') || (entry.length > 1 && !entry.includes('..'))

/** An IPv6 address without its brackets. */
function hostnameOf(value: string): string | null {
  const url = URL.parse(value)
  if (url?.protocol !== 'http:' && url?.protocol !== 'https:') return null
  return url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
}

function isPrivateIpv4(hostname: string): boolean {
  if (isIP(hostname) !== 4) return false
  if (hostname.startsWith('127.')) return true

  const [a, b] = hostname.split('.').map(Number)
  return a === 10
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 169 && b === 254)
}

interface RequestGuard {
  /** A client that is no page, and a same-origin GET, send none. `host` is the `Host` header of
   * the same request. */
  isAllowedOrigin: (origin?: string | null, host?: string | null) => boolean
  /** For the `Host` header: a page can point a name of its own at this computer, and the
   *  requests to it are then same-origin, without an `Origin` that shows them. */
  isAllowedHost: (host?: string | null) => boolean
}

/** `WORKFLOW_CORS_ORIGINS` replaces the list of origins, `YACO_ALLOWED_HOSTNAMES` adds to it.
 * Unlike Vite, a leading dot does not allow the bare domain: the default `.local` would allow a
 * host `local`. -> See: doc/main/app/security.md */
export function createRequestGuard(env: NodeJS.ProcessEnv): RequestGuard {
  const explicitOrigins = parseList(env.WORKFLOW_CORS_ORIGINS)
  const explicitHosts = explicitOrigins.map(origin => hostnameOf(origin))

  const configured = parseList(env.YACO_ALLOWED_HOSTNAMES).map(h => h.toLowerCase())
  const rejected = configured.filter(entry => !isUsableEntry(entry))
  if (rejected.length > 0) {
    console.warn(`YACO_ALLOWED_HOSTNAMES: ignoring unusable ${rejected.join(', ')}`)
  }

  const allowedHostnames = [
    ...DEFAULT_ALLOWED_HOSTNAMES,
    ...configured.filter(isUsableEntry),
  ]

  const isAllowedHostname = (hostname: string): boolean =>
    allowedHostnames.some(allowed =>
      allowed.startsWith('.') ? hostname.endsWith(allowed) : hostname === allowed)

  return {
    isAllowedOrigin: (origin, host) => {
      if (!origin) return true
      const hostname = hostnameOf(origin)
      if (hostname === null) return false
      if (explicitOrigins.length > 0) return explicitOrigins.includes(origin)
      // The page of an address that this server answered at, for example a tailnet address.
      const isOwnAddress = isIP(hostname) !== 0 && new URL(origin).host === host
      return isOwnAddress || isAllowedHostname(hostname) || isPrivateIpv4(hostname)
    },
    isAllowedHost: (host) => {
      if (!host) return true // HTTP/1.0: no browser sends it.
      const hostname = hostnameOf(`http://${host}`)
      return hostname !== null
        && (isIP(hostname) !== 0 || isAllowedHostname(hostname) || explicitHosts.includes(hostname))
    },
  }
}
