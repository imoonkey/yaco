import { Hono } from 'hono'
import { createMiddleware } from 'hono/factory'

/** A phone can sleep between a write and its answer. */
export const ANSWER_KEPT_MS = 3_600_000

const GIVEN_UP = Response.json({ error: 'The connection was lost.' }, { status: 409 })

const answers = new Map<string, Promise<Response>>()

function keep(id: string, answer: Promise<Response>): void {
  answers.set(id, answer)
  setTimeout(() => answers.delete(id), ANSWER_KEPT_MS).unref()
}

/** A browser sends a write again by itself when its connection dies, also one that arrived. The
 * same id is the same write: it is done once, and each copy gets its answer. */
export const once = createMiddleware(async (c, next) => {
  const id = c.req.header('X-Request-Id')
  if (!id || c.req.method === 'GET') return next()
  const known = answers.get(id)
  if (known) return (await known).clone()
  const answer = next().then(() => c.res.clone())
  keep(id, answer)
  await answer
})

/** The page asks for an answer that it lost. A write that did not arrive is refused from now on,
 * because the network can still bring it. `knownMs`: this server knows all writes since then. */
export const requestRoutes = new Hono().delete('/:id', async (c) => {
  const id = c.req.param('id')
  if (!answers.has(id)) keep(id, Promise.resolve(GIVEN_UP))
  const answer = await answers.get(id)!
  if (answer === GIVEN_UP) return c.json({ knownMs: Math.min(performance.now(), ANSWER_KEPT_MS) })
  return c.json({ answer: { status: answer.status, body: await answer.clone().json().catch(() => null) } })
})
