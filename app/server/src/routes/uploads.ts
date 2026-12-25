import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { readFile } from 'node:fs/promises'
import { UPLOAD_MAX_BYTES } from '../lib/constants'
import { fail } from '../lib/response'
import { findUpload, mimeOf, saveFile, saveUpload } from '../lib/uploads'

const app = new Hono()

app.onError((e, c) => {
  console.error('[uploads]', e)
  return fail(c, 500, (e as NodeJS.ErrnoException).code === 'ENOSPC' ? 'the disk of the server is full' : e.message)
})

const limit = (what: string) => bodyLimit({
  maxSize: UPLOAD_MAX_BYTES,
  onError: c => fail(c, 413, `the ${what} is larger than ${UPLOAD_MAX_BYTES / 1024 / 1024} MB`),
})

/** The header is no word on the type: a page of another origin cannot send this one without a
 * preflight, which the server refuses. */
const isBytes = (c: Context) => c.req.header('content-type') === 'application/octet-stream'

app.post('/', limit('image'), async (c) => {
  if (!isBytes(c)) return fail(c, 415, 'send the image as application/octet-stream')
  const name = await saveUpload(Buffer.from(await c.req.arrayBuffer()))
  return name ? c.json({ name }) : fail(c, 415, 'not a PNG, JPEG, GIF or WebP image')
})

app.post('/files', limit('file'), async (c) => {
  if (!isBytes(c)) return fail(c, 415, 'send the file as application/octet-stream')
  const bytes = Buffer.from(await c.req.arrayBuffer())
  if (bytes.length === 0) return fail(c, 400, 'the file is empty')
  return c.json({ path: await saveFile(c.req.query('name') ?? '', bytes) })
})

app.get('/:name', async (c) => {
  const path = await findUpload(c.req.param('name'))
  if (!path) return fail(c, 404, 'no such image')
  return c.body(await readFile(path), 200, {
    'Content-Type': mimeOf(path),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=86400, immutable',
  })
})

export { app as uploadRoutes }
