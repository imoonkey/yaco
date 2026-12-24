import { createMiddleware } from 'hono/factory'
import { fail } from '../lib/response'

/** Refuse a request that is not JSON. The JSON media type forces a CORS preflight, so a
 *  page on another origin cannot send the write as a "simple" request. */
export const requireJson = createMiddleware(async (c, next) => {
  const type = c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase()
  if (type !== 'application/json') return fail(c, 415, 'content-type must be application/json')
  await next()
})
