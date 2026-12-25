/** Only server time counts, and a watermark only goes up: a second device or a wrong clock must
 * not bring a read row back. -> See: doc/main/app/ui/notifications.md */

import { Hono, type Context } from 'hono'
import { currentAttentionSnapshot, readAttentionAsk, notifyAttentionWatermarkChange } from '../lib/attention-runtime'
import { addDismissedActGeneration, mergeUnreadWatermarks } from '../lib/ui-state'
import { broadcastChange } from '../lib/notify'
import { answerStart, closeAsk } from 'yaco-cli/core/agent'
import { sendToSession } from '../lib/agent'
import { sendAnswer } from '../lib/asks'
import { YacoCommandError } from '../lib/yaco-cli'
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

  const matched = snapshot.needsYou.find(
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

  // A question is gone for good: "no answer" is what its row says.
  const asked = matched.ask && await readAttentionAsk(generation)
  if (asked) await closeAsk(asked.ask.sessionId, asked.ask.id, asked.ask.at)
  else if (!matched.ask) await addDismissedActGeneration(generation)
  return changed(c)
})

function notDelivered(c: Context, session: string, err: unknown, unsure: string): Response {
  if (err instanceof YacoCommandError && (err.code === 'CONFLICT' || err.code === 'LOCK')) return fail(c, 409, err.reason)
  if (err instanceof YacoCommandError && err.code === 'NOT_FOUND') return fail(c, 409, 'the session ended or has another name')
  console.error(`[attention] the answer to ${session}:`, err)
  return fail(c, 500, unsure)
}

/** The answer of the user to a question that an agent has open. */
app.post('/answer', async (c) => {
  const body = await readJsonObject(c)
  if (body instanceof Response) return body
  const { generation, option } = body
  if (typeof generation !== 'string' || !Number.isInteger(option)) return fail(c, 400, 'generation and option required')
  const asked = await readAttentionAsk(generation)
  if (!asked) return fail(c, 409, 'the question is closed or has changed')
  if (!asked.ask.options[option as number]) return fail(c, 400, 'no such option')
  try {
    const sent = await sendAnswer(asked.ask, option as number, (text) => sendToSession(asked.session.name, text, { ifReady: true, conversation: asked.ask.sessionId }))
    return sent ? changed(c) : fail(c, 409, 'another tap sends it now, or it is closed')
  } catch (err) {
    return notDelivered(c, asked.session.name, err, 'it is not certain that the agent has it. Look at its session')
  }
})

/** The start of an answer in the terminal of the agent. The user finishes and sends it there. */
app.post('/draft', async (c) => {
  const body = await readJsonObject(c)
  if (body instanceof Response) return body
  if (typeof body.generation !== 'string') return fail(c, 400, 'generation required')
  const asked = await readAttentionAsk(body.generation)
  if (!asked) return fail(c, 409, 'the question is closed or has changed')
  try {
    await sendToSession(asked.session.name, answerStart(asked.ask), { draft: true, conversation: asked.ask.sessionId })
    return c.body(null, 204)
  } catch (err) {
    return notDelivered(c, asked.session.name, err, 'it is not certain that the input box has it')
  }
})

export const attentionRoutes = app
