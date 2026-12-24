import { Hono } from 'hono'
import { isLoggedIn, logout as sdkLogout } from 'weixin-agent-sdk'
import { getAuthSnapshot } from '../lib/wechat/auth'
import { isInitialized, shutdownWeChat } from '../lib/wechat'
import { getLoginState, startLogin, resetLoginState } from '../lib/wechat/login-flow'
import { fail } from '../lib/response'
import { isChannelEnabled, setChannelEnabled } from '../lib/channels/enabled'
import { initWeChat } from '../lib/wechat'

const app = new Hono()

app.get('/status', (c) => {
  return c.json({
    enabled: isChannelEnabled('wechat'),
    initialized: isInitialized(),
    loggedIn: isLoggedIn(),
    auth: getAuthSnapshot(),
    login: getLoginState(),
  })
})

/** Off keeps the credentials, so that the next start needs no QR scan. `/logout` deletes them. */
app.post('/enabled', async (c) => {
  const { enabled } = await c.req.json<{ enabled?: unknown }>()
  if (typeof enabled !== 'boolean') return fail(c, 400, 'enabled must be a boolean')

  setChannelEnabled('wechat', enabled)
  if (enabled) {
    await initWeChat()
  } else {
    // Do not refuse it during a login: a QR that nobody scans would keep the channel on without
    // end.
    resetLoginState()
    shutdownWeChat()
  }
  return c.json({ enabled, login: getLoginState() })
})

app.post('/login', (c) => {
  if (!isChannelEnabled('wechat')) {
    return fail(c, 400, 'wechat channel is off')
  }
  return c.json(startLogin())
})

app.post('/login/reset', (c) => {
  resetLoginState()
  return c.json(getLoginState())
})

app.post('/logout', (c) => {
  resetLoginState()
  shutdownWeChat()
  sdkLogout({ log: (msg) => console.log(`[wechat-logout] ${msg}`) })
  resetLoginState()
  return c.json(getLoginState())
})

export const wechatRoutes = app
