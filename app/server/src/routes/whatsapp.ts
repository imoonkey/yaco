import { Hono } from 'hono'
import { fail } from '../lib/response'
import {
  initWhatsApp,
  logoutWhatsApp,
  shutdownWhatsApp,
  getLoginState,
  isReady,
  isInitialized,
} from '../lib/whatsapp'
import { getAuthSnapshot } from '../lib/whatsapp/auth'
import { isChannelEnabled, setChannelEnabled } from '../lib/channels/enabled'

const app = new Hono()

app.get('/status', (c) => {
  return c.json({
    enabled: isChannelEnabled('whatsapp'),
    initialized: isInitialized(),
    loggedIn: isReady(),
    auth: getAuthSnapshot(),
    login: getLoginState(),
  })
})

/** Off ends a headless Chrome of some hundred MB, and keeps the pairing, so that the next start
 * needs no QR scan. `/logout` deletes it. */
app.post('/enabled', async (c) => {
  const { enabled } = await c.req.json<{ enabled?: unknown }>()
  if (typeof enabled !== 'boolean') return fail(c, 400, 'enabled must be a boolean')

  setChannelEnabled('whatsapp', enabled)
  if (enabled) {
    // Not awaited: Chrome needs 10 to 30 s. The page polls /status.
    void initWhatsApp()
  } else {
    await shutdownWhatsApp()
  }
  return c.json({ enabled, login: getLoginState() })
})

app.post('/login', async (c) => {
  if (!isChannelEnabled('whatsapp')) {
    return fail(c, 400, 'whatsapp channel is off')
  }
  void initWhatsApp()
  return c.json(getLoginState())
})

app.post('/logout', async (c) => {
  await logoutWhatsApp()
  return c.json(getLoginState())
})

export const whatsappRoutes = app
