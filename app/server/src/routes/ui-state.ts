import { Hono } from 'hono'
import { getPinnedSessions, setPinnedSessions } from '../lib/ui-state'
import { broadcastUiStateChange } from '../lib/notify'
import { notifyAttentionUiStateChange } from '../lib/attention-runtime'
import { fail } from '../lib/response'
import { readJsonObject } from '../middleware/json'

const app = new Hono()

app.get('/pinned-sessions', async (c) => {
  const project = c.req.query('project')
  if (!project) return fail(c, 400, 'project query parameter is required')
  const sessions = await getPinnedSessions(project)
  return c.json(sessions)
})

app.put('/pinned-sessions', async (c) => {
  const project = c.req.query('project')
  if (!project) return fail(c, 400, 'project query parameter is required')

  const body = await readJsonObject(c)
  if (body instanceof Response) return body
  const { sessions } = body
  if (!Array.isArray(sessions) || !sessions.every((s) => typeof s === 'string')) {
    return fail(c, 400, 'sessions must be a string[]')
  }

  await setPinnedSessions(project, sessions)
  notifyAttentionUiStateChange()
  broadcastUiStateChange()
  return c.body(null, 204)
})

export const uiStateRoutes = app
