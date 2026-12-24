import { Hono, type Context } from 'hono'
import { createMiddleware } from 'hono/factory'
import { PENDING_SESSION_ID, UPLOAD_MAX_PER_MESSAGE } from '../lib/constants'
import { getHistory } from '../lib/history'
import { answerAgentSession, closeAgentSession, interruptAgentSession, queryAgentStatus, readSessionsFromStateFiles, readAllSessionsFromStateFiles, renameAgentSession, sendToSession, startAgentSession, type AgentSessionState } from '../lib/agent'
import { YacoCommandError } from '../lib/yaco-cli'
import { loadProjects } from '../lib/projects'
import { computeProjectSessionCounts } from '../lib/session-counts'
import { invalidateSummaryCache, resolveSessionSummaries, summaryEpoch } from '../lib/session-summary'
import { captureSessionScreen, captureSessionText, closeShellSession, listShellSessions, startShellSession } from '../lib/terminal'
import { findUpload } from '../lib/uploads'
import { buildSearchIndex } from '../lib/search-index'
import { SESSION_NAME_RE } from '../lib/session-names'
import { readSessionState } from '../lib/session-state'
import { requireJson } from '../middleware/json'
import { buildContinuePrompt, TranscriptChanged } from '../lib/session-continue'
import { fail } from '../lib/response'
import { shareNext, type Runs } from '../lib/share-running'
import { extractWorktreeSlug } from '../lib/worktree'
import { emitRefresh } from '../lib/notify'
import { watchChat } from '../lib/chat-watch'
import { leaseLiveText, liveTextOf } from '../lib/live-text-lease'
import { resolveProjectForPath } from 'yaco-cli/core/agent'
import { readComposer } from 'yaco-cli/core/agent/composer'
import { hasTypedInput, suggestedReply, suggestsReplies } from 'yaco-cli/core/agent/input-box'
import type { LiveText } from 'yaco-cli/core/agent/live-text'
import { readLiveTurn, runningToolsDir, type LiveTurn } from 'yaco-cli/core/agent/live'
import { readPromptView } from 'yaco-cli/core/agent/prompts'
import { readChatPage, readSubagentSteps, type ChatCursor } from 'yaco-cli/core/agent/transcript'
import { WORKTREES_DIR } from 'yaco-cli/core/paths'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const app = new Hono()

/** GET / by project (or '' for all). A change can be the reason of a request, so the
 *  answer comes from a read that started after it. */
const sessionRuns: Runs<unknown[]> = new Map()

/** Drop cached session summaries so a rename or restart re-resolves labels.
 *  Also push an SSE 'sessions' refresh so every client repaints immediately rather
 *  than waiting on the 30s poll or the (debounce-prone) sessions-dir file watcher. */
function signalSessionsChange(): void {
  invalidateSummaryCache()
  emitRefresh('sessions')
}

async function buildSessionsResponse(projectName: string | null): Promise<unknown[]> {
  const readEpoch = summaryEpoch()
  const projects = await loadProjects()
  const shellSessions = await listShellSessions(projects)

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

  const summaries = await resolveSessionSummaries(agentSessions, readEpoch)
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

/** Gives the state of the agent session in the path: 400 for a name that is not valid, 404
 *  when it has no state. */
const withState = createMiddleware<{ Variables: { state: AgentSessionState } }>(async (c, next) => {
  const handle = c.req.param('handle') ?? ''
  if (!SESSION_NAME_RE.test(handle)) return fail(c, 400, 'invalid session name')
  const state = await readSessionState(handle)
  if (!state) return fail(c, 404, `no agent session named "${handle}"`)
  c.set('state', state)
  await next()
})

app.get('/', async (c) => {
  const projectName = c.req.query('project') ?? null
  return c.json(await shareNext(sessionRuns, projectName ?? '', () => buildSessionsResponse(projectName)))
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
    const project = resolveProjectForPath(cwd, projects)?.name ?? cwd.replace(/\/+$/, '').split('/').pop() ?? 'unknown'

    if (provider === 'shell') {
      const shellName = await startShellSession(cwd, project, name)
      signalSessionsChange()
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
    signalSessionsChange()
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
    signalSessionsChange()
    return c.json({ name: started.handle })
  } catch (e) {
    return fail(c, e instanceof TranscriptChanged ? 409 : 500, e instanceof Error ? e.message : String(e))
  }
})

/** `{active, total}` for each project: all that the project list shows of the sessions. */
app.get('/counts', async (c) => {
  const projects = await loadProjects()
  const shellSessions = await listShellSessions(projects)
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

const BAD_CURSOR = 'give at most one of before and after, as a byte offset; large=1 only with before'
const SUBAGENT_STEPS_MAX = 50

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
  if (cursor === null) return fail(c, 400, BAD_CURSOR)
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

/** One page of the log of a subagent. No watch: only a chat that has it open polls it. */
app.get('/:handle/subagents/:agent/chat', withState, async (c) => {
  const cursor = parseChatCursor(c.req.queries())
  if (cursor === null) return fail(c, 400, BAD_CURSOR)
  const page = await readChatPage(c.var.state, cursor, undefined, c.req.param('agent'))
  return page.ok ? c.json({ ...page.value, live: null }) : fail(c, page.code === 'NOT_FOUND' ? 404 : 500, page.message)
})

/** The last step of each `agent`. One that is not known is absent. */
app.get('/:handle/subagent-steps', withState, async (c) => {
  const agents = c.req.queries('agent') ?? []
  if (agents.length > SUBAGENT_STEPS_MAX) return fail(c, 400, `at most ${SUBAGENT_STEPS_MAX} agents`)
  return c.json(await readSubagentSteps(c.var.state, agents))
})

/** What a message to the agent can name: its skills and commands, and their tokens. */
app.get('/:handle/composer', withState, async (c) => {
  const { state } = c.var
  const composer = await readComposer(state.provider, state.sessionPath)
  return composer ? c.json(composer) : fail(c, 404, `${state.provider} has no composer`)
})

/** The files and folders below the working directory of the session: the agent resolves
 *  a path in a message from there. */
app.get('/:handle/files', withState, async (c) => {
  const { state } = c.var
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
app.get('/:handle/suggestion', withState, async (c) => {
  const { state } = c.var
  if (state.status !== 'idle' || !suggestsReplies(state.provider)) return c.json({ text: null })
  try {
    return c.json({ text: suggestedReply(await captureSessionScreen(c.req.param('handle')), state.provider) })
  } catch (e) {
    return fail(c, 500, e instanceof Error ? e.message : String(e))
  }
})

/** What a `blocked` session asks, and whether Chat can answer it. The records of the hooks
 *  have the text and the screen says which one is open, so this costs one tmux process. */
app.get('/:handle/prompt', withState, async (c) => {
  const { state } = c.var
  if (state.status !== 'blocked') return c.json({ prompt: null })
  try {
    return c.json({ prompt: await readPromptView(state, await captureSessionScreen(c.req.param('handle'))) })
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

app.post('/:handle/interrupt', withState, async (c) => {
  const { state } = c.var
  try {
    const interrupted = await interruptAgentSession(c.req.param('handle'))
    return c.json({ inputHeld: interrupted && await inputHeldAfterStop(c.req.param('handle'), state.provider) })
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
    signalSessionsChange()
    return c.json({ name })
  } catch (e) {
    return c.json({ error: String(e) }, 500)
  }
})

app.post('/:handle/close', async (c) => {
  const handle = c.req.param('handle')
  const { provider } = await c.req.json<{ provider?: string }>().catch(() => ({ provider: undefined }))
  try {
    // An agent can run in a shell and end there. A kill of the agent leaves the shell of the
    // user, so the row that the user saw must still be true.
    const isAgent = await readSessionState(handle) !== null
    if (provider !== undefined && (provider !== 'shell') !== isAgent) {
      return c.json({ error: isAgent ? 'an agent runs in this session now' : 'the agent ended' }, 409)
    }
    if (!isAgent && await closeShellSession(handle, provider === 'shell')) {
      signalSessionsChange()
      return c.json({})
    }

    await closeAgentSession(handle)
    signalSessionsChange()
    return c.json({})
  } catch {
    return c.json({ error: 'failed to close session' }, 500)
  }
})

export const sessionRoutes = app
