import { Hono, type Context } from 'hono'
import { createMiddleware } from 'hono/factory'
import { UPLOAD_MAX_BYTES, UPLOAD_MAX_PER_MESSAGE } from '../lib/constants'
import { getHistory } from '../lib/history'
import { withoutMarkdown } from '../lib/plain-text'
import { answerAgentSession, closeAgentSession, continueStoppedSessions, closeAgentMenu, interruptAgentSession, takeBackInput, readModelChoices, setAgentModel, readSessionsFromStateFiles, readSessionTree, readAllSessionsFromStateFiles, readStateFiles, renameAgentSession, sendToSession, openAgentSession, takesInputNow, type AgentSessionState } from '../lib/agent'
import { YacoCommandError, failFromCliError } from '../lib/yaco-cli'
import { loadProjects } from '../lib/projects'
import { computeProjectSessionCounts } from '../lib/session-counts'
import { invalidateSummaryCache, resolveSessionSummaries, summaryEpoch } from '../lib/session-summary'
import { captureSessionScreen, captureSessionText, closeShellSession, listShellSessions, startShellSession, wasLost } from '../lib/terminal'
import { findUpload, imageMime } from '../lib/uploads'
import { buildSearchIndex } from '../lib/search-index'
import { SESSION_NAME_RE } from '../lib/session-names'
import { readSessionState } from '../lib/session-state'
import { withKeyedLock } from '../lib/keyed-lock'
import { requireJson } from '../middleware/json'
import { buildContinuePrompt, TranscriptChanged } from '../lib/session-continue'
import { fail } from '../lib/response'
import { shareNext, type Runs } from '../lib/share-running'
import { extractWorktreeSlug, listRegisteredWorktrees } from '../lib/worktree'
import { emitRefresh } from '../lib/notify'
import { watchChat } from '../lib/chat-watch'
import { leaseLiveText, liveTextOf } from '../lib/live-text-lease'
import { isPathDescendantOrEqual, resolveProjectForPath } from 'yaco-cli/core/agent'
import { readComposer } from 'yaco-cli/core/agent/composer'
import { hasTypedInput, suggestedReply, suggestsReplies } from 'yaco-cli/core/agent/input-box'
import { readMenu } from 'yaco-cli/core/agent/menu'
import type { LiveText } from 'yaco-cli/core/agent/live-text'
import { readLiveTurn, runningToolsDir, type LiveTurn } from 'yaco-cli/core/agent/live'
import { readPromptView } from 'yaco-cli/core/agent/prompts'
import { readChatImage, readChatPage, readChatText, type ChatTextPart, readSubagentSteps, shownMode, type ChatCursor } from 'yaco-cli/core/agent/transcript'
import { WORKTREES_DIR } from 'yaco-cli/core/paths'
import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const app = new Hono()

/** A change can be the reason of a request, so the answer comes from a read that started after
 * it. */
const sessionRuns: Runs<unknown[]> = new Map()

/** The watcher of the sessions is debounced, so push the change at once. */
function signalSessionsChange(): void {
  invalidateSummaryCache()
  emitRefresh('sessions')
}

async function buildSessionsResponse(projectName: string | null): Promise<unknown[]> {
  const readEpoch = summaryEpoch()
  const projects = await loadProjects()
  const shellSessions = await listShellSessions(projects)

  let agentSessions
  if (projectName) {
    const project = projects.find(item => item.name === projectName)
    agentSessions = project ? await readSessionTree(project, projects) : []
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
    ...(s.status === 'idle' && s.notice && { notice: withoutMarkdown(s.notice) }),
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

/** A page asks for the result right after the start: it is kept for this long. */
const START_RESULT_MS = 60_000
type StartResult = { takesInput: boolean } | { error: string }
/** The starts whose session can be attached. */
const starts = new Map<string, Promise<StartResult>>()

async function openSession(...args: Parameters<typeof openAgentSession>): Promise<string> {
  const { handle, started, takesInput } = await openAgentSession(...args)
  const result = started.then(
    async () => {
      signalSessionsChange()
      return { takesInput: await takesInput() }
    },
    (e: unknown) => {
      signalSessionsChange()
      return { error: e instanceof Error ? e.message : String(e) }
    },
  )
  starts.set(handle, result)
  void result.then(() => {
    setTimeout(() => { if (starts.get(handle) === result) starts.delete(handle) }, START_RESULT_MS).unref()
  })
  signalSessionsChange()
  return handle
}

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

app.get('/lost', async (c) => {
  const createdAt = Date.parse(c.req.query('createdAt') ?? '')
  if (Number.isNaN(createdAt)) return fail(c, 400, 'createdAt must be a time')
  return c.json({ lost: await wasLost(createdAt) })
})

/** A killed agent leaves its state file until the next reconcile. PID 0 is a start. */
function hasEnded(pid: number): boolean {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return false
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

/** The checkout of `cwd`: a session of a worktree must not go on in the main folder. */
async function resumeFolder(cwd: string, projectPath: string): Promise<string> {
  const holding = (await listRegisteredWorktrees(projectPath))
    .filter(({ path, isPrimary }) => !isPrimary && isPathDescendantOrEqual(cwd, path))
    .sort((a, b) => b.path.length - a.path.length)
  return holding[0]?.path ?? projectPath
}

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
    const owner = resolveProjectForPath(cwd, projects)
    const project = owner?.name ?? cwd.replace(/\/+$/, '').split('/').pop() ?? 'unknown'

    if (provider === 'shell') {
      const shellName = await startShellSession(cwd, project, name)
      signalSessionsChange()
      return c.json({ name: shellName })
    }

    if (!resumeId) return c.json({ name: await openSession(provider, name, cwd, prompt) })
    const folder = owner ? await resumeFolder(cwd, owner.path) : cwd
    // Two sessions on one conversation would both write its log.
    return c.json(await withKeyedLock(`resume ${provider} ${resumeId}`, async () => {
      const running = (await readStateFiles()).find(s => s.provider === provider && s.sessionId === resumeId && s.status !== 'crashed' && !hasEnded(s.pid))
      if (running) return { name: running.handle, folderGone: false }
      return { name: await openSession(provider, name, folder, prompt, resumeId), folderGone: folder === owner?.path && !existsSync(cwd) }
    }))
  } catch (e) {
    return c.json({ error: String(e) }, 500)
  }
})

/** Answers when the provider takes input or a dialog waits for the user, or with the error of its start. */
app.get('/:handle/started', async (c) => {
  const handle = c.req.param('handle')
  if (!SESSION_NAME_RE.test(handle)) return fail(c, 400, 'invalid session name')
  const result = await starts.get(handle) ?? { takesInput: await takesInputNow(handle) }
  return 'error' in result ? fail(c, 500, result.error) : c.json(result)
})

app.post('/continue-stopped', requireJson, async (c) => {
  const body = await c.req.json<{ sessions?: unknown } | null>().catch(() => null)
  const names = body?.sessions
  if (!Array.isArray(names) || names.length === 0 || !names.every((name) => typeof name === 'string' && SESSION_NAME_RE.test(name))) {
    return fail(c, 400, 'sessions must be a list of session names')
  }
  try {
    await continueStoppedSessions(names)
    return c.json({})
  } catch (e) {
    return failKeys(c, e)
  }
})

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
    return c.json({ name: await openSession(body.provider, undefined, state.sessionPath, prompt) })
  } catch (e) {
    return fail(c, e instanceof TranscriptChanged ? 409 : 500, e instanceof Error ? e.message : String(e))
  }
})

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

function parseChatCursor({ before = [], after = [], large = [] }: Record<string, string[]>): ChatCursor | undefined | null {
  const [raw, ...others] = [...before, ...after]
  if (large.length > 0 && (large.join() !== '1' || before.length === 0)) return null
  if (raw === undefined) return undefined
  const offset = Number(raw)
  if (others.length > 0 || !/^\d+$/.test(raw) || !Number.isSafeInteger(offset)) return null
  if (before.length === 0) return { after: offset }
  return large.length > 0 ? { before: offset, large: true } : { before: offset }
}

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

/** The name of the log is in the URL, so the answer never changes. */
app.get('/:handle/chat-images/:log/:offset{[0-9]{1,15}}/:index{[0-9]{1,3}}', withState, async (c) => {
  const { log, offset, index } = c.req.param()
  const image = await readChatImage(c.var.state, { logId: log, offset: Number(offset), index: Number(index), agent: c.req.query('agent') })
  if (!image.ok) return fail(c, image.code === 'INVALID' ? 413 : 500, image.message)
  const mime = image.value && imageMime(image.value)
  if (!image.value || !mime) return fail(c, 404, 'no such image')
  if (image.value.length > UPLOAD_MAX_BYTES) return fail(c, 413, `the image is larger than ${UPLOAD_MAX_BYTES / 1024 / 1024} MB`)
  return c.body(new Uint8Array(image.value), 200, {
    'Content-Type': mime,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=86400, immutable',
  })
})

const CHAT_TEXT_MAX = 2_000_000

app.get('/:handle/chat-texts/:log/:offset{[0-9]{1,15}}/:index{[0-9]{1,3}}/:part{input|text|diff}', withState, async (c) => {
  const { log, offset, index, part } = c.req.param()
  const text = await readChatText(c.var.state, { logId: log, offset: Number(offset), index: Number(index), part: part as ChatTextPart, agent: c.req.query('agent') })
  if (!text.ok) return fail(c, text.code === 'INVALID' ? 413 : 500, text.message)
  if (text.value === null) return fail(c, 404, 'no such text')
  if (text.value.length > CHAT_TEXT_MAX) return fail(c, 413, `the text is longer than ${CHAT_TEXT_MAX / 1_000_000} million characters`)
  return c.text(text.value, 200, { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=86400, immutable' })
})

app.get('/:handle/subagents/:agent/chat', withState, async (c) => {
  const cursor = parseChatCursor(c.req.queries())
  if (cursor === null) return fail(c, 400, BAD_CURSOR)
  const page = await readChatPage(c.var.state, cursor, undefined, c.req.param('agent'))
  return page.ok ? c.json({ ...page.value, live: null }) : fail(c, page.code === 'NOT_FOUND' ? 404 : 500, page.message)
})

app.get('/:handle/subagent-steps', withState, async (c) => {
  const agents = c.req.queries('agent') ?? []
  if (agents.length > SUBAGENT_STEPS_MAX) return fail(c, 400, `at most ${SUBAGENT_STEPS_MAX} agents`)
  return c.json(await readSubagentSteps(c.var.state, agents))
})

app.get('/:handle/composer', withState, async (c) => {
  const { state } = c.var
  const composer = await readComposer(state.provider, state.sessionPath)
  return composer ? c.json(composer) : fail(c, 404, `${state.provider} has no composer`)
})

app.get('/:handle/files', withState, async (c) => {
  const { state } = c.var
  return c.json(await buildSearchIndex(state.sessionPath, false))
})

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
  const body = await c.req.json<{ text?: unknown; images?: unknown; draft?: unknown } | null>().catch(() => null)
  const { text, images: names = [] } = body ?? {}
  if (!Array.isArray(names) || names.length > UPLOAD_MAX_PER_MESSAGE) return fail(c, 400, `images must be a list of at most ${UPLOAD_MAX_PER_MESSAGE}`)
  if (typeof text !== 'string' || (!text.trim() && names.length === 0)) return fail(c, 400, 'text required')
  if (body?.draft === true && names.length > 0) return fail(c, 400, 'a draft has no images')
  const state = await readSessionState(handle)
  if (!state) return fail(c, 404, `no agent session named "${handle}"`)
  // A send ends with Enter, and Enter accepts an open dialog. A `starting` session can have one
  // too.
  if (state.status !== 'idle' && state.status !== 'processing') {
    return fail(c, 409, `session is ${state.status}; answer it in its terminal`)
  }
  const images = await Promise.all(names.map(findUpload))
  if (!images.every(path => path !== null)) return fail(c, 400, 'an image is no longer on the server; remove it and attach it again')
  try {
    await sendToSession(handle, text, body?.draft === true ? { draft: true } : { ifReady: true, images })
    return c.json({})
  } catch (e) {
    return failKeys(c, e)
  }
})

app.get('/:handle/suggestion', withState, async (c) => {
  const { state } = c.var
  if (state.status !== 'idle' || !suggestsReplies(state.provider)) return c.json({ text: null })
  try {
    return c.json({ text: suggestedReply(await captureSessionScreen(c.req.param('handle')), state.provider) })
  } catch (e) {
    return fail(c, 500, e instanceof Error ? e.message : String(e))
  }
})

app.get('/:handle/menu', withState, async (c) => {
  const { state } = c.var
  if (state.status !== 'idle' && state.status !== 'processing') return c.json({ menu: null })
  try {
    return c.json({ menu: readMenu(await captureSessionScreen(c.req.param('handle')), state.provider) })
  } catch (e) {
    return fail(c, 500, e instanceof Error ? e.message : String(e))
  }
})

app.post('/:handle/take-back', withState, async (c) => {
  const { text, waiting } = await c.req.json<{ text?: unknown; waiting?: unknown }>().catch(() => ({ text: undefined, waiting: undefined }))
  if (typeof text !== 'string' || !text.trim()) return fail(c, 400, 'text required')
  try {
    await takeBackInput(c.req.param('handle'), text, waiting === true)
    return c.json({})
  } catch (e) {
    return failKeys(c, e)
  }
})

app.get('/:handle/mode', withState, async (c) => {
  const { state } = c.var
  if (state.provider !== 'claude') return c.json({})
  try {
    return c.json({ mode: shownMode(await captureSessionScreen(c.req.param('handle')), state.provider) })
  } catch (e) {
    return fail(c, 500, e instanceof Error ? e.message : String(e))
  }
})

app.post('/:handle/close-menu', withState, async (c) => {
  try {
    await closeAgentMenu(c.req.param('handle'))
    return c.json({})
  } catch (e) {
    return failKeys(c, e)
  }
})

app.get('/:handle/models', withState, async (c) => {
  try {
    return c.json(await readModelChoices(c.req.param('handle')) as object)
  } catch (e) {
    return failKeys(c, e)
  }
})

app.post('/:handle/model', withState, async (c) => {
  const { model, effort } = await c.req.json<{ model?: unknown; effort?: unknown } | null>().catch(() => null) ?? {}
  if (typeof model !== 'string' || typeof effort !== 'string') return fail(c, 400, 'model and effort required')
  try {
    await setAgentModel(c.req.param('handle'), model, effort)
    return c.json({})
  } catch (e) {
    return failKeys(c, e)
  }
})

app.get('/:handle/prompt', withState, async (c) => {
  const { state } = c.var
  if (state.status !== 'blocked') return c.json({ prompt: null })
  try {
    return c.json({ prompt: await readPromptView(state, await captureSessionScreen(c.req.param('handle'))) })
  } catch (e) {
    return fail(c, 500, e instanceof Error ? e.message : String(e))
  }
})

/** A 409 with `partial`, or a 500 with `unknown`, means that keys went out: only Terminal can
 * tell. */
app.post('/:handle/answer', async (c) => {
  const handle = c.req.param('handle')
  if (!SESSION_NAME_RE.test(handle)) return fail(c, 400, 'invalid session name')
  const body = await c.req.json<{ id?: unknown; answers?: unknown; decision?: unknown; text?: unknown; row?: unknown; show?: unknown } | null>().catch(() => null)
  if (!body) return fail(c, 400, 'id, and answers or a decision required')
  if (!await readSessionState(handle)) return fail(c, 404, `no agent session named "${handle}"`)
  try {
    const already = await answerAgentSession(handle, { id: body.id, answers: body.answers, decision: body.decision, text: body.text, row: body.row, show: body.show })
    return c.json(already ? { already } : {})
  } catch (e) {
    if (e instanceof YacoCommandError && e.code === 'USAGE') return fail(c, 400, e.reason)
    return failKeys(c, e)
  }
})

/** Time for the TUI to put a stopped prompt back into its input box. */
const INPUT_RETURN_MS = 2000
const INPUT_LOOK_MS = 250

async function inputHeldAfterStop(handle: string, provider: string, end: number): Promise<boolean> {
  const isHeld = async () => hasTypedInput(await captureSessionScreen(handle), provider)
  try {
    while (!await isHeld()) {
      if (Date.now() >= end) return false
      await sleep(INPUT_LOOK_MS)
    }
    return true
  } catch (e) {
    console.warn(`[sessions] cannot read the input box of ${handle} after a stop:`, e)
    return false // The stop itself worked, and the next send looks again.
  }
}

app.post('/:handle/interrupt', withState, async (c) => {
  const { state } = c.var
  try {
    const startedAt = Date.now()
    const { interrupted, ended } = await interruptAgentSession(c.req.param('handle'))
    // The end is in the log some time after the Escape, so all that comes back is there then.
    return c.json({ inputHeld: interrupted && await inputHeldAfterStop(c.req.param('handle'), state.provider, ended ? 0 : startedAt + INPUT_RETURN_MS) })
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
    // An agent can run in a shell and end there. A kill of the agent leaves the shell of the user,
    // so the row that the user saw must still be true.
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
  } catch (e) {
    return failFromCliError(c, e)
  }
})

export const sessionRoutes = app
