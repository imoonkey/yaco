import { isIP } from 'node:net'

// Hostnames trusted with no configuration. A leading dot means "this domain and
// everything under it", so `.local` covers every mDNS name.
const DEFAULT_ALLOWED_HOSTNAMES = ['localhost', '::1', '.local']

const parseList = (value: string | undefined): string[] =>
  (value ?? '').split(',').map(s => s.trim()).filter(Boolean)

// A leading-dot entry needs a real domain after the dot. A bare `.` would
// otherwise match every hostname a browser writes with the DNS root dot
// (`evil.example.`), turning one stray character into an open allowlist.
const isUsableEntry = (entry: string): boolean =>
  !entry.startsWith('.') || (entry.length > 1 && !entry.includes('..'))

/** The hostname of an http(s) URL, an IPv6 address without its brackets, or null. */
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
  /** For the `Origin` header. A client that is no page, and a same-origin GET, send none.
   *  `host` is the `Host` header of the same request. */
  isAllowedOrigin: (origin?: string | null, host?: string | null) => boolean
  /** For the `Host` header: a page can point a name of its own at this computer, and the
   *  requests to it are then same-origin, without an `Origin` that shows them. */
  isAllowedHost: (host?: string | null) => boolean
}

/**
 * Builds the checks used by both the HTTP middleware and the WebSocket upgrade handler.
 *
 * - `WORKFLOW_CORS_ORIGINS` — comma-separated exact origins. When set it is the
 *   entire allowlist of origins; nothing else is trusted.
 * - `YACO_ALLOWED_HOSTNAMES` — comma-separated hostnames trusted in addition to
 *   loopback and private-LAN addresses, for reaching the app over a LAN or
 *   tailnet name. A leading dot allows the subdomains of a domain
 *   (`.example.ts.net`), the same syntax Vite's `server.allowedHosts` takes, so
 *   one value configures both processes. Vite additionally admits the bare
 *   domain; this guard does not, because the shipped `.local` default would
 *   then trust a single-label `local` origin that nobody configured.
 *
 * A host is allowed when it is an address, one of those hostnames, or the host of an
 * exact origin. A reverse proxy can put its own address there. Without exact origins, the
 * page of an address is allowed when the request goes to that same address.
 */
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
