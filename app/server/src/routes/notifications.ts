import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { addSSEClient, removeSSEClient } from '../lib/notify'
import { SSE_HEARTBEAT_MS } from '../lib/constants'

/** A client that stops to read, as on a machine that sleeps, can stay connected. Above this
 *  much unsent data its stream ends; it reads everything again when it reconnects. */
export const MAX_UNSENT_CHARS = 1_000_000

const app = new Hono()

app.get('/stream', (c) => {
  return streamSSE(c, async (stream) => {
    let unsent = 0
    const writer = (event: string, data: string) => {
      if (unsent > MAX_UNSENT_CHARS) return stream.abort()
      unsent += data.length
      void stream.writeSSE({ data, event }).finally(() => { unsent -= data.length })
    }
    addSSEClient(writer, c.req.query('scoped') === '1')
    stream.onAbort(() => removeSSEClient(writer))

    // Heartbeat every 30s to keep connection alive through proxies
    while (!stream.aborted) {
      await stream.writeSSE({ data: '', event: 'heartbeat' })
      await stream.sleep(SSE_HEARTBEAT_MS)
    }
  })
})

export const notificationRoutes = app
