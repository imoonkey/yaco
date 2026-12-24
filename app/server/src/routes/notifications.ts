import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { addSSEClient, boundedWriter, removeSSEClient } from '../lib/notify'
import { SSE_HEARTBEAT_MS } from '../lib/constants'

const app = new Hono()

app.get('/stream', (c) => {
  return streamSSE(c, async (stream) => {
    const writer = boundedWriter((event, data) => stream.writeSSE({ data, event }), () => stream.abort())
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
