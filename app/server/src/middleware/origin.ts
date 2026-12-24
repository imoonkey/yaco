import { createMiddleware } from 'hono/factory'
import { fail } from '../lib/response'

/** Refuse a request from a page of an origin that is not allowed. CORS only hides the
 *  answer from such a page: a "simple" POST has its effect without a preflight. */
export const requireAllowedOrigin = (isAllowed: (origin?: string | null) => boolean) =>
  createMiddleware(async (c, next) => {
    if (!isAllowed(c.req.header('origin'))) return fail(c, 403, 'origin not allowed')
    await next()
  })
