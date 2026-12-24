import { Hono, type Context } from 'hono'
import { PENDING_SESSION_ID, UPLOAD_MAX_PER_MESSAGE } from '../lib/constants'
import { getHistory } from '../lib/history'
import { answerAgentSession, closeAgentSession, interruptAgentSession, queryAgentStatus, readSessionsFromStateFiles, readAllSessionsFromStateFiles, renameAgentSession, sendToSession, startAgentSession } from '../lib/agent'
import { YacoCommandError } from '../lib/yaco-cli'
import { loadProjects } from '../lib/projects'
import { computeProjectSessionCounts } from '../lib/session-counts'
import { invalidateSummaryCache, resolveSessionSummaries } from '../lib/session-summary'
import { captureSessionScreen, captureSessionText, closeShellSession, listShellSessions, startShellSession } from '../lib/terminal'
import { findUpload } from '../lib/uploads'
import { buildSearchIndex } from '../lib/search-index'
import { SESSION_NAME_RE } from '../lib/session-names'
import { readSessionState } from '../lib/session-state'
import { requireJson } from '../middleware/json'
import { buildContinuePrompt, TranscriptChanged } from '../lib/session-continue'
import { fail } from '../lib/response'
import { extractWorktreeSlug } from '../lib/worktree'
import { isPathDescendantOrEqual } from '../lib/agent'
import { emitRefresh } from '../lib/notify'
import { watchChat } from '../lib/chat-watch'
import { leaseLiveText, liveTextOf } from '../lib/live-text-lease'
import { readComposer } from 'yaco-cli/core/agent/composer'
import { hasTypedInput, suggestedReply, suggestsReplies } from 'yaco-cli/core/agent/input-box'
import type { LiveText } from 'yaco-cli/core/agent/live-text'
import { readLiveTurn, runningToolsDir, type LiveTurn } from 'yaco-cli/core/agent/live'
import { readPromptView } from 'yaco-cli/core/agent/prompts'
import { readChatPage, type ChatCursor } from 'yaco-cli/core/agent/transcript'
import { WORKTREES_DIR } from 'yaco-cli/core/paths'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const app = new Hono()

/** Coalesce concurrent identical /api/sessions requests, keyed by project (or '' for all). */
const sessionsInflight = new Map<string, Promise<unknown[]>>()

/** Drop any in-flight cached responses so the next GET reads fresh state, and
 *  drop cached session summaries so a rename or restart re-resolves labels.
 *  Sessions GET aggregates across all projects, so any mutation invalidates everything.
 *  Also push an SSE 'sessions' refresh so every client repaints immediately rather
 *  than waiting on the 30s poll or the (debounce-prone) sessions-dir file watcher. */
function invalidateSessionsCache(): void {
  sessionsInflight.clear()
  invalidateSummaryCache()
  emitRefresh('sessions')
}

async function buildSessionsResponse(projectName: string | null): Promise<unknown[]> {
  const [shellSessions, projects] = await Promise.all([listShellSessions(), loadProjects()])

  // Read state files (always fresh — picks up new sessions immediately).
  // This is a PURE read; it never mutates state. Stale state files (stuck at
  // "processing" when hooks fail) are corrected out-of-band by the 60s session
  // reconciler, which calls `yaco agent list --reconcile` — the CLI owns all
  // GC and status-correction writes.
  let agentSessions
  if (projectName) {
    const project = projects.find(item => item.name === projectName)
    agentSessions = project ? await readSessionsFromStateFiles(project) : []
  } else {
    agentSessions = await readAllSessionsFromStateFiles(projects)
  }

  const summaries = await resolveSessionSummaries(agentSessions)
  const worktreesByProject = new Map(projects.map(project => [
    project.name,
    join(project.path, WORKTREES_DIR),
  ]))
  const enriched = agentSessions.map(s => ({
    ...s,
    summary: summaries.get(s.name) ?? '',
    worktree: worktreesByProject.has(s.project)
      ? extractWorktreeSlug(s.sessionPath, worktreesByProject.get(s.project)!)
      : undefined,
  }))

  const filteredShell = projectName
    ? shellSessions.filter(s => s.project === projectName)
    : shellSessions

  return [...enriched, ...filteredShell.map(s => ({ ...s, summary: '' }))]
}

app.get('/', async (c) => {
  const projectName = c.req.query('project') ?? null
  const key = projectName ?? ''
  let pending = sessionsInflight.get(key)
  if (!pending) {
    pending = buildSessionsResponse(projectName)
      .finally(() => sessionsInflight.delete(key))
    sessionsInflight.set(key, pending)
  }
  return c.json(await pending)
})

app.post('/start', requireJson, async (c) => {
  const { provider, name, cwd, prompt, resumeId } = await c.req.json<{
    provider: string
    name?: string
    cwd: string
    prompt?: string
    resumeId?: string
  }>()
  if (!provider || !cwd) {
    return c.json({ error: 'provider and cwd required' }, 400)
  }
  try {
    const projects = await loadProjects()
    // Use longest-prefix match for nested projects (e.g., /foo/bar over /foo)
    let bestProject: typeof projects[number] | undefined
    for (const item of projects) {
      if (!isPathDescendantOrEqual(cwd, item.path)) continue
      if (!bestProject || item.path.length > bestProject.path.length) bestProject = item
    }
    const project = bestProject?.name ?? cwd.replace(/\/+$/, '').split('/').pop() ?? 'unknown'

    if (provider === 'shell') {
      const shellName = await startShellSession(cwd, project, name)
      invalidateSessionsCache()
      return c.json({ name: shellName })
    }

    // Idempotency preflight: if resuming, query CLI for live session with this sessionId
    if (resumeId) {
      const liveSessions = await queryAgentStatus(cwd)
      const existing = liveSessions.find(
        s => s.provider === provider && s.sessionId === resumeId && s.sessionId !== PENDING_SESSION_ID
      )
      if (existing) return c.json({ name: existing.name })
    }

    const { handle } = await startAgentSession(provider, name, cwd, prompt, resumeId)
    invalidateSessionsCache()
    return c.json({ name: handle })
  } catch (e) {
    return c.json({ error: String(e) }, 500)
  }
})

/** Start a session that goes on with the work of this one, in the same folder. This one is
 *  only read. */
app.post('/:handle/continue', requireJson, async (c) => {
  const handle = c.req.param('handle')
  if (!SESSION_NAME_RE.test(handle)) return fail(c, 400, 'invalid session name')
  const body = await c.req.json<{ provider?: unknown } | null>().catch(() => null)
  if (typeof body?.provider !== 'string') return fail(c, 400, 'provider required')
  const state = await readSessionState(handle)
  if (!state) return fail(c, 404, `no agent session named "${handle}"`)
  const folder = await stat(state.sessionPath).catch(() => null)
  if (!folder?.isDirectory()) return fail(c, 409, `the folder of the session is gone: ${state.sessionPath}`)
  try {
    const prompt = await buildContinuePrompt(state)
    if (!prompt) return fail(c, 409, 'the session has no transcript yet')
    const started = await startAgentSession(body.provider, undefined, state.sessionPath, prompt)
    invalidateSessionsCache()
    return c.json({ name: started.handle })
  } catch (e) {
    return fail(c, e instanceof TranscriptChanged ? 409 : 500, e instanceof Error ? e.message : String(e))
  }
})

/** `{active, total}` for each project: all that the project list shows of the sessions. */
app.get('/counts', async (c) => {
  const [shellSessions, projects] = await Promise.all([listShellSessions(), loadProjects()])
  return c.json(computeProjectSessionCounts([...await readAllSessionsFromStateFiles(projects), ...shellSessions]))
})

app.get('/history', async (c) => {
  const projectName = c.req.query('project')
  if (!projectName) return c.json({ error: 'project query param required' }, 400)

  const projects = await loadProjects()
  const project = projects.find(item => item.name === projectName)
  if (!project) return c.json({ error: `project "${projectName}" not found` }, 404)

  const liveSessions = await readSessionsFromStateFiles(project)
  return c.json(await getHistory(project.path, liveSessions))
})

const TEXT_LINES_DEFAULT = 1000
const TEXT_LINES_MAX = 10_000

/** Pane text for copying out of the terminal where xterm selection is unusable
 *  (touch devices). Works for agent and shell sessions alike — both are tmux. */
app.get('/:handle/text', async (c) => {
  const handle = c.req.param('handle')
  if (!SESSION_NAME_RE.test(handle)) return c.json({ error: 'invalid session name' }, 400)
  const requested = Number(c.req.query('lines') ?? TEXT_LINES_DEFAULT)
  if (!Number.isInteger(requested) || requested < 1) return c.json({ error: 'lines must be a positive integer' }, 400)
  try {
    const text = await captureSessionText(handle, Math.min(requested, TEXT_LINES_MAX))
    return c.json({ text })
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : String(e) }, 500)
  }
})

/** The page a chat request asks for: none is the newest, null is a bad request. */
function parseChatCursor({ before = [], after = [], large = [] }: Record<string, string[]>): ChatCursor | undefined | null {
  const [raw, ...others] = [...before, ...after]
  if (large.length > 0 && (large.join() !== '1' || before.length === 0)) return null
  if (raw === undefined) return undefined
  const offset = Number(raw)
  if (others.length > 0 || !/^\d+$/.test(raw) || !Number.isSafeInteger(offset)) return null
  if (before.length === 0) return { after: offset }
  return large.length > 0 ? { before: offset, large: true } : { before: offset }
}

/** One page of an agent session's chat, read from its provider log, and what the agent
 *  does right now. A read also keeps the watches on them alive, which signal what comes
 *  next. */
app.get('/:handle/chat', async (c) => {
  const handle = c.req.param('handle')
  if (!SESSION_NAME_RE.test(handle)) return fail(c, 400, 'invalid session name')
  const cursor = parseChatCursor(c.req.queries())
  if (cursor === null) return fail(c, 400, 'give at most one of before and after, as a byte offset; large=1 only with before')
  const state = await readSessionState(handle)
  if (!state) return fail(c, 404, `no agent session named "${handle}"`)
  let live: (LiveTurn & { text?: LiveText }) | null = null
  const page = await readChatPage(state, cursor, async (log) => {
    const text = await leaseLiveText(state)
    await Promise.all([watchChat(handle, 'log', log), watchChat(handle, 'tools', runningToolsDir(handle)), watchChat(handle, 'text', text)])
    // Before the log: what ends in between, a call or a reply, is in the page then.
    live = await readLiveTurn(state).catch((e: unknown) => {
      console.warn(`[sessions] cannot read the running tools of ${handle}:`, e)
      return null
    })
    if (live) live = { ...live, text: await liveTextOf(state, live.turn) }
  })
  return page.ok ? c.json({ ...page.value, live }) : fail(c, 500, page.message)
})

/** What a message to the agent can name: its skills and commands, and their tokens. */
app.get('/:handle/composer', async (c) => {
  const handle = c.req.param('handle')
  if (!SESSION_NAME_RE.test(handle)) return fail(c, 400, 'invalid session name')
  const state = await readSessionState(handle)
  if (!state) return fail(c, 404, `no agent session named "${handle}"`)
  const composer = await readComposer(state.provider, state.sessionPath)
  return composer ? c.json(composer) : fail(c, 404, `${state.provider} has no composer`)
})

/** The files and folders below the working directory of the session: the agent resolves
 *  a path in a message from there. */
app.get('/:handle/files', async (c) => {
  const handle = c.req.param('handle')
  if (!SESSION_NAME_RE.test(handle)) return fail(c, 400, 'invalid session name')
  const state = await readSessionState(handle)
  if (!state) return fail(c, 404, `no agent session named "${handle}"`)
  return c.json(await buildSearchIndex(state.sessionPath, false))
})

/** The answer to a send or a Stop that failed. A refusal (409) means that the terminal
 *  has a dialog or unsent text, or that another send is at work. */
function failKeys(c: Context, e: unknown): Response {
  if (e instanceof YacoCommandError) {
    const isRefusal = e.code === 'CONFLICT' || e.code === 'LOCK'
    const { partial, unknown } = (e.details ?? {}) as { partial?: true; unknown?: true }
    if (isRefusal || unknown) return fail(c, isRefusal ? 409 : 500, e.reason, { partial, unknown })
  }
  return fail(c, 500, e instanceof Error ? e.message : String(e))
}

app.post('/:handle/send', async (c) => {
  const handle = c.req.param('handle')
  if (!SESSION_NAME_RE.test(handle)) return fail(c, 400, 'invalid session name')
  const body = await c.req.json<{ text?: unknown; images?: unknown } | null>().catch(() => null)
  const { text, images: names = [] } = body ?? {}
  if (!Array.isArray(names) || names.length > UPLOAD_MAX_PER_MESSAGE) return fail(c, 400, `images must be a list of at most ${UPLOAD_MAX_PER_MESSAGE}`)
  if (typeof text !== 'string' || (!text.trim() && names.length === 0)) return fail(c, 400, 'text required')
  const state = await readSessionState(handle)
  if (!state) return fail(c, 404, `no agent session named "${handle}"`)
  // A send ends with Enter, and Enter accepts an open dialog. A `blocked` session has
  // one, and a `starting` session can have one.
  if (state.status !== 'idle' && state.status !== 'processing') {
    return fail(c, 409, `session is ${state.status}; answer it in its terminal`)
  }
  const images = await Promise.all(names.map(findUpload))
  if (!images.every(path => path !== null)) return fail(c, 400, 'an image is no longer on the server; remove it and attach it again')
  try {
    await sendToSession(handle, text, { ifReady: true, images })
    return c.json({})
  } catch (e) {
    return failKeys(c, e)
  }
})

/** The reply that the TUI suggests in its empty input box, or null. It is only on the
 *  screen, so this costs one tmux process: ask for it seldom. */
app.get('/:handle/suggestion', async (c) => {
  const handle = c.req.param('handle')
  if (!SESSION_NAME_RE.test(handle)) return fail(c, 400, 'invalid session name')
  const state = await readSessionState(handle)
  if (!state) return fail(c, 404, `no agent session named "${handle}"`)
  if (state.status !== 'idle' || !suggestsReplies(state.provider)) return c.json({ text: null })
  try {
    return c.json({ text: suggestedReply(await captureSessionScreen(handle), state.provider) })
  } catch (e) {
    return fail(c, 500, e instanceof Error ? e.message : String(e))
  }
})

/** What a `blocked` session asks, and whether Chat can answer it. The records of the hooks
 *  have the text and the screen says which one is open, so this costs one tmux process. */
app.get('/:handle/prompt', async (c) => {
  const handle = c.req.param('handle')
  if (!SESSION_NAME_RE.test(handle)) return fail(c, 400, 'invalid session name')
  const state = await readSessionState(handle)
  if (!state) return fail(c, 404, `no agent session named "${handle}"`)
  if (state.status !== 'blocked') return c.json({ prompt: null })
  try {
    return c.json({ prompt: await readPromptView(state, await captureSessionScreen(handle)) })
  } catch (e) {
    return fail(c, 500, e instanceof Error ? e.message : String(e))
  }
})

/** Answer that prompt. The CLI validates the answer and presses the keys. A 409 with
 *  `partial`, or a 500 with `unknown`, means that keys went out: only Terminal can tell. */
app.post('/:handle/answer', async (c) => {
  const handle = c.req.param('handle')
  if (!SESSION_NAME_RE.test(handle)) return fail(c, 400, 'invalid session name')
  const body = await c.req.json<{ id?: unknown; answers?: unknown; decision?: unknown } | null>().catch(() => null)
  if (!body) return fail(c, 400, 'id, and answers or a decision required')
  if (!await readSessionState(handle)) return fail(c, 404, `no agent session named "${handle}"`)
  try {
    const already = await answerAgentSession(handle, { id: body.id, answers: body.answers, decision: body.decision })
    return c.json(already ? { already } : {})
  } catch (e) {
    if (e instanceof YacoCommandError && e.code === 'USAGE') return fail(c, 400, e.reason)
    return failKeys(c, e)
  }
})

/** Time for the TUI to put a stopped prompt back into its input box. */
const INPUT_RETURN_MS = 500

/** True when the input box holds text after a Stop: a TUI can put a prompt that it
 *  did not start, or that waited, back there. */
async function inputHeldAfterStop(handle: string, provider: string): Promise<boolean> {
  await sleep(INPUT_RETURN_MS)
  try {
    return hasTypedInput(await captureSessionScreen(handle), provider)
  } catch (e) {
    console.warn(`[sessions] cannot read the input box of ${handle} after a stop:`, e)
    return false // The stop itself worked, and the next send looks again.
  }
}

app.post('/:handle/interrupt', async (c) => {
  const handle = c.req.param('handle')
  if (!SESSION_NAME_RE.test(handle)) return fail(c, 400, 'invalid session name')
  const state = await readSessionState(handle)
  if (!state) return fail(c, 404, `no agent session named "${handle}"`)
  try {
    const interrupted = await interruptAgentSession(handle)
    return c.json({ inputHeld: interrupted && await inputHeldAfterStop(handle, state.provider) })
  } catch (e) {
    return failKeys(c, e)
  }
})

app.post('/:handle/pause', async (c) => {
  const handle = c.req.param('handle')
  try {
    await sendToSession(handle, '/stop', { ifReady: true })
    return c.json({})
  } catch (e) {
    return failKeys(c, e)
  }
})

app.post('/:handle/resume', async (c) => {
  const handle = c.req.param('handle')
  const { prompt } = await c.req.json<{ prompt?: unknown }>()
  if (prompt !== undefined && typeof prompt !== 'string') return fail(c, 400, 'prompt must be a string')
  try {
    await sendToSession(handle, prompt || 'continue', { ifReady: true })
    return c.json({})
  } catch (e) {
    return failKeys(c, e)
  }
})

app.post('/:handle/rename', async (c) => {
  const handle = c.req.param('handle')
  const { name } = await c.req.json<{ name: string }>()
  if (!name) return c.json({ error: 'name required' }, 400)
  try {
    await renameAgentSession(handle, name)
    invalidateSessionsCache()
    return c.json({ name })
  } catch (e) {
    return c.json({ error: String(e) }, 500)
  }
})

app.post('/:handle/close', async (c) => {
  const handle = c.req.param('handle')
  try {
    if (await closeShellSession(handle)) {
      invalidateSessionsCache()
      return c.json({})
    }

    await closeAgentSession(handle)
    invalidateSessionsCache()
    return c.json({})
  } catch {
    return c.json({ error: 'failed to close session' }, 500)
  }
})

export const sessionRoutes = app
