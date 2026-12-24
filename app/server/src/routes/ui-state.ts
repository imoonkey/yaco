import { Hono } from 'hono'
import {
  getPinnedSessions, setPinnedSessions,
  getUnreadWatermarks, mergeUnreadWatermarks,
  type UnreadWatermarksPatch,
} from '../lib/ui-state'
import { broadcastChange } from '../lib/notify'
import { notifyAttentionPinChange, notifyAttentionWatermarkChange } from '../lib/attention-runtime'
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
  // A pin reclassifies a session's owner (delegated → owned), which changes its
  // Ready handoff — recompute + push the attention snapshot (parallels F2).
  notifyAttentionPinChange()
  broadcastChange('ui-state:changed')
  return c.body(null, 204)
})

app.get('/unread-watermarks', async (c) => {
  return c.json(await getUnreadWatermarks())
})

app.put('/unread-watermarks', async (c) => {
  const body = await readJsonObject(c)
  if (body instanceof Response) return body
  const isNumberMap = (v: unknown): v is Record<string, number> => {
    if (v === undefined) return true // optional map
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false
    return Object.values(v as Record<string, unknown>).every((n) => typeof n === 'number' && Number.isFinite(n))
  }
  for (const key of ['projectReadAt', 'sessionReadAt', 'taskReadAt', 'recentClearedAt'] as const) {
    if (!isNumberMap(body[key])) {
      return fail(c, 400, `${key} must be a Record<string, number>`)
    }
  }

  // Monotonic-max merge: a client PUTting an older value must not lower the
  // stored watermark (spec §5.3). Returns the persisted (merged) values.
  await mergeUnreadWatermarks(body as UnreadWatermarksPatch)
  notifyAttentionWatermarkChange()
  broadcastChange('ui-state:changed')
  return c.body(null, 204)
})

export const uiStateRoutes = app
