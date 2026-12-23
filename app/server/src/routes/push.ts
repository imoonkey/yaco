/** Web Push routes. A subscription receives session names and notices, so these
 *  refuse a foreign `Origin`: without that, any site open in a browser on this
 *  machine could subscribe a device of its own with a plain cross-site POST. */

import { Hono, type Context } from 'hono'
import { pushQueue } from '../lib/attention-runtime'
import { createOriginGuard } from '../lib/origin'
import { fail } from '../lib/response'
import { pushStore } from '../lib/web-push'
import { parseSubscription } from '../lib/web-push/subscription'

const isAllowedOrigin = createOriginGuard(process.env)

const app = new Hono()

app.use('*', async (c, next) => {
  if (!isAllowedOrigin(c.req.header('origin'))) return fail(c, 403, 'origin not allowed')
  await next()
})

async function readBody(c: Context): Promise<Record<string, unknown>> {
  const body: unknown = await c.req.json().catch(() => null)
  return body && typeof body === 'object' ? body as Record<string, unknown> : {}
}

/** The public VAPID key that a browser subscribes with. */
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

/** A page on this device has shown these attention generations. */
app.post('/shown', async (c) => {
  const { endpoint, generations } = await readBody(c)
  if (typeof endpoint !== 'string' || !Array.isArray(generations) || !generations.every((g) => typeof g === 'string')) {
    return fail(c, 400, 'endpoint and generations are required')
  }
  pushQueue.markShown(endpoint, generations)
  return c.body(null, 204)
})

export const pushRoutes = app
