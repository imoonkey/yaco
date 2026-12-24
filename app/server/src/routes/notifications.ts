import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { addSSEClient, removeSSEClient } from '../lib/notify'
import { SSE_HEARTBEAT_MS } from '../lib/constants'

/** A client that stops to read, as on a machine that sleeps, can stay connected. Above this
 *  much unsent data its stream ends, and it connects again when it reads again. */
export const MAX_UNSENT_BYTES = 1_000_000
/** What an event that waits takes in memory without its data. */
export const EVENT_BYTES = 2_000

const app = new Hono()

app.get('/stream', (c) => {
  return streamSSE(c, async (stream) => {
    let unsent = 0
    const writer = (event: string, data: string) => {
      if (unsent > MAX_UNSENT_BYTES) return stream.abort()
      const size = EVENT_BYTES + data.length
      unsent += size
      void stream.writeSSE({ data, event }).finally(() => { unsent -= size })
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
