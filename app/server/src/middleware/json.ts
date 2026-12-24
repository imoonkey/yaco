import type { Context } from 'hono'
import { createMiddleware } from 'hono/factory'
import { fail } from '../lib/response'

/** Refuse a request that is not JSON. The JSON media type forces a CORS preflight, so a
 *  page on another origin cannot send the write as a "simple" request. */
export const requireJson = createMiddleware(async (c, next) => {
  const type = c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase()
  if (type !== 'application/json') return fail(c, 415, 'content-type must be application/json')
  await next()
})

/** The body when it is a JSON object, else the 400 answer. */
export async function readJsonObject(c: Context): Promise<Record<string, unknown> | Response> {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return fail(c, 400, 'invalid JSON body')
  }
  return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : fail(c, 400, 'body must be an object')
}
