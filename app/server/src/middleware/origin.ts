import { createMiddleware } from 'hono/factory'
import { fail } from '../lib/response'

/** CORS only hides the answer from a page of another origin: a "simple" POST has its effect
 * without a preflight, and so has a GET for an `<img>`, which has no `Origin`. */
export const requireAllowedOrigin = (isAllowed: (origin?: string | null, host?: string | null) => boolean) =>
  createMiddleware(async (c, next) => {
    const origin = c.req.header('origin')
    const isForeign = !origin && c.req.header('sec-fetch-site') === 'cross-site'
    if (isForeign || !isAllowed(origin, c.req.header('host'))) return fail(c, 403, 'origin not allowed')
    await next()
  })

export const requireAllowedHost = (isAllowed: (host?: string | null) => boolean) =>
  createMiddleware(async (c, next) => {
    const host = c.req.header('host')
    if (!isAllowed(host)) return fail(c, 403, `host not allowed: set YACO_ALLOWED_HOSTNAMES=${host?.replace(/:\d+$/, '')} in the environment of yaco-app or in ~/.yaco/.env, and start it again`)
    await next()
  })

/** No other site puts the app in a frame, and no browser runs a file as a type that it guesses. */
export const pageHeaders = createMiddleware(async (c, next) => {
  await next()
  c.header('X-Frame-Options', 'SAMEORIGIN')
  c.header('X-Content-Type-Options', 'nosniff')
})
