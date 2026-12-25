/** Only server time counts, and a watermark only goes up: a second device or a wrong clock must
 * not bring a read row back. -> See: doc/main/app/ui/notifications.md */

import { Hono, type Context } from 'hono'
import { currentAttentionSnapshot, notifyAttentionWatermarkChange } from '../lib/attention-runtime'
import { addDismissedActGeneration, mergeUnreadWatermarks } from '../lib/ui-state'
import { broadcastChange } from '../lib/notify'
import { fail } from '../lib/response'
import { readJsonObject } from '../middleware/json'
import { DEFAULT_FEED_LIMIT, MAX_FEED_LIMIT, feedPage, parseCursor } from '../lib/attention-feed'
import type { AttentionItem, AttentionSnapshot } from '../lib/attention-projection'

const app = new Hono()

function parseIntParam(raw: string | undefined): number | null {
  if (raw === undefined || raw === '') return null
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

const readSnapshot = (c: Context): Promise<AttentionSnapshot | Response> =>
  currentAttentionSnapshot().catch((err: unknown) => {
    console.error(`[attention] ${c.req.path} projection failed:`, err)
    return fail(c, 500, 'failed to project attention snapshot')
  })

function changed(c: Context): Response {
  notifyAttentionWatermarkChange()
  broadcastChange('ui-state:changed')
  return c.body(null, 204)
}

app.get('/feed', async (c) => {
  const limitParam = parseIntParam(c.req.query('limit'))
  const limit = Math.min(MAX_FEED_LIMIT, Math.max(0, limitParam ?? DEFAULT_FEED_LIMIT))
  const cursor = parseCursor(c.req.query('before'))

  const snapshot = await readSnapshot(c)
  if (snapshot instanceof Response) return snapshot

  return c.json(feedPage(snapshot, limit, cursor))
})

function latestKeyTs(snapshot: AttentionSnapshot, scope: 'session' | 'task', project: string, key: string): number {
  const all: AttentionItem[] = [...snapshot.needsYou, ...snapshot.ready, ...snapshot.recent]
  let max = 0
  for (const it of all) {
    if (it.subject.project !== project) continue
    if (scope === 'session' && it.subject.kind === 'session' && it.subject.sessionName === key) {
      if (it.tsMs > max) max = it.tsMs
    } else if (scope === 'task' && it.subject.kind === 'task' && it.subject.taskId === key) {
      if (it.tsMs > max) max = it.tsMs
    }
  }
  return max
}

app.post('/ack', async (c) => {
  const body = await readJsonObject(c)
  if (body instanceof Response) return body
  const { scope, project, key } = body
  if (scope !== 'project' && scope !== 'session' && scope !== 'task') {
    return fail(c, 400, "scope must be 'project' | 'session' | 'task'")
  }
  if (typeof project !== 'string' || !project) {
    return fail(c, 400, 'project must be a non-empty string')
  }
  if ((scope === 'session' || scope === 'task') && (typeof key !== 'string' || !key)) {
    return fail(c, 400, `key is required for scope '${scope}'`)
  }

  const now = Date.now()

  if (scope === 'project') {
    await mergeUnreadWatermarks({ projectReadAt: { [project]: now } })
  } else {
    // Not later than now: an event with a future time must not hide the next ones.
    const snapshot = await readSnapshot(c)
    if (snapshot instanceof Response) return snapshot
    const keyStr = key as string
    const upTo = Math.min(now, latestKeyTs(snapshot, scope, project, keyStr) || now)
    const scopeKey = `${project}::${keyStr}`
    const patch =
      scope === 'session'
        ? { sessionReadAt: { [scopeKey]: upTo } }
        : { taskReadAt: { [scopeKey]: upTo } }
    await mergeUnreadWatermarks(patch)
  }

  return changed(c)
})

app.post('/clear', async (c) => {
  const body = await readJsonObject(c)
  if (body instanceof Response) return body
  const { project } = body
  if (typeof project !== 'string' || !project) {
    return fail(c, 400, 'project must be a non-empty string')
  }

  await mergeUnreadWatermarks({ recentClearedAt: { [project]: Date.now() } })
  return changed(c)
})

function needsYouKey(it: AttentionItem): string {
  return it.subject.kind === 'session' ? it.subject.sessionName : it.subject.kind === 'task' ? it.subject.taskId : it.type
}

app.post('/dismiss', async (c) => {
  const body = await readJsonObject(c)
  if (body instanceof Response) return body
  const { project, kind, key, generation } = body
  if (typeof project !== 'string' || !project) {
    return fail(c, 400, 'project must be a non-empty string')
  }
  if (kind !== 'session' && kind !== 'task' && kind !== 'sessions') {
    return fail(c, 400, "kind must be 'session' | 'task' | 'sessions'")
  }
  if (typeof key !== 'string' || !key) {
    return fail(c, 400, 'key must be a non-empty string')
  }
  if (typeof generation !== 'string' || !generation) {
    return fail(c, 400, 'generation must be a non-empty string')
  }

  const snapshot = await readSnapshot(c)
  if (snapshot instanceof Response) return snapshot

  const matched = snapshot.needsYou.some(
    (it) =>
      it.subject.project === project &&
      it.subject.kind === kind &&
      needsYouKey(it) === key &&
      it.generation === generation,
  )
  if (!matched) {
    // The row changed between render and click. Never dismiss a generation that the user did not
    // see.
    return fail(c, 409, 'no matching needsYou item — refresh and retry')
  }

  await addDismissedActGeneration(generation)
  return changed(c)
})

export const attentionRoutes = app
