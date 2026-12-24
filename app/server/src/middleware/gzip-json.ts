import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import type { MiddlewareHandler } from 'hono'
import { appendVary, pickEncoding } from '../lib/static-encoding.js'

const gzipAsync = promisify(gzip)
/** A smaller body fits in one packet with its headers. */
const MIN_SIZE = 1024
/** A fifth more bytes than the default level, in a third of the time. */
const LEVEL = 3

/** Only JSON: event streams, NDJSON and files must keep their chunks. */
export const gzipJson: MiddlewareHandler = async (c, next) => {
  await next()
  if (!/^application\/json\b/i.test(c.res.headers.get('Content-Type') ?? '')) return
  const headers = new Headers(c.res.headers)
  appendVary(headers, 'Accept-Encoding')
  let body = Buffer.from(await c.res.arrayBuffer())
  if (body.length >= MIN_SIZE && pickEncoding(c.req.header('accept-encoding'), { br: false, gz: true }) === 'gzip') {
    body = await gzipAsync(body, { level: LEVEL })
    headers.set('Content-Encoding', 'gzip')
    headers.delete('Content-Length')
  }
  const { status } = c.res
  c.res = undefined
  c.res = new Response(body, { status, headers })
}
