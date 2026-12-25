/** A subscription receives session names and notices. Without the check of the `Origin`, any site
 * that is open on this machine could subscribe a device of its own by a plain POST. */

import { Hono, type Context } from 'hono'
import { pushQueue } from '../lib/attention-runtime'
import { createRequestGuard } from '../lib/origin'
import { fail } from '../lib/response'
import { pushStore } from '../lib/web-push'
import { parseSubscription } from '../lib/web-push/subscription'
import { requireAllowedOrigin } from '../middleware/origin'

const app = new Hono()

app.use('*', requireAllowedOrigin(createRequestGuard(process.env).isAllowedOrigin))

async function readBody(c: Context): Promise<Record<string, unknown>> {
  const body: unknown = await c.req.json().catch(() => null)
  return body && typeof body === 'object' ? body as Record<string, unknown> : {}
}

app.get('/key', async (c) => c.json({ publicKey: (await pushStore.vapidKeys()).publicKey }))

app.post('/subscribe', async (c) => {
  const subscription = parseSubscription(await readBody(c))
  if (!subscription) return fail(c, 400, 'not a subscription of a known push service')
  await pushStore.add(subscription)
  return c.body(null, 204)
})

app.post('/unsubscribe', async (c) => {
  const { endpoint } = await readBody(c)
  if (typeof endpoint !== 'string') return fail(c, 400, 'endpoint must be a string')
  await pushStore.remove(endpoint)
  return c.body(null, 204)
})

const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === 'string')

app.post('/seen', async (c) => {
  const { generations } = await readBody(c)
  if (!isStringArray(generations)) return fail(c, 400, 'generations is required')
  pushQueue.markSeen(generations)
  return c.body(null, 204)
})

app.post('/shown', async (c) => {
  const { endpoint, generations } = await readBody(c)
  if (typeof endpoint !== 'string' || !isStringArray(generations)) {
    return fail(c, 400, 'endpoint and generations are required')
  }
  pushQueue.markShown(endpoint, generations)
  return c.body(null, 204)
})

export const pushRoutes = app
