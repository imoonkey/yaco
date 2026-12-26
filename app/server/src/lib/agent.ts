import { spawn } from 'child_process'
import { existsSync } from 'fs'
import { readdir, readFile } from 'fs/promises'
import { basename, join } from 'path'
import { setTimeout as sleep } from 'timers/promises'
import {
  buildDefaultSessionName,
  isParentOf,
  isPathDescendantOrEqual,
  normalizeProjectPath,
  providerCatalog,
  resolveProjectForPath,
  toSessionRow,
  type AgentSessionRow,
} from 'yaco-cli/core/agent'
import { inputBoxOpen } from 'yaco-cli/core/agent/input-box'
import { paneTarget } from 'yaco-cli/core/agent/tmux-escape'
import type { Project } from './projects'
import { validateSessionName } from './session-names'
import { captureSessionScreen } from './terminal'
import { readSessionState, renamedTo } from './session-state'
import { buildChildProcessEnv } from './ssh-auth'
import { cancelAgentOutput } from './channels/agent-output'
import { parseFailure, runYacoJson, spawnOutput, YacoCommandError } from './yaco-cli'
import {
  YACO_AGENT_COMMAND_TIMEOUT_MS,
  YACO_AGENT_SEND_IMAGE_TIMEOUT_MS,
  YACO_AGENT_CONTINUE_TIMEOUT_MS,
  YACO_AGENT_SEND_TIMEOUT_MS,
  YACO_AGENT_STATUS_TIMEOUT_MS,
  AGENT_SESSIONS_DIR,
  YACO_PATH,
} from './constants'

export { isPathDescendantOrEqual } from 'yaco-cli/core/agent'

type ProjectRef = Pick<Project, 'name' | 'path'>

export type AgentSession = Omit<AgentSessionRow, 'projectPath'> & Partial<Pick<AgentSessionRow, 'projectPath'>>

export type AgentSessionState = Omit<AgentSessionRow, 'name' | 'project' | 'projectPath' | 'question'> & {
  handle: string
  createdAt: string
  parentCreatedAt?: string
  parentSessionId?: string
  pane?: string
}

const VALID_STATUSES = new Set(['starting', 'idle', 'processing', 'blocked', 'crashed'])

function getStateSessionPath(state: AgentSessionState): string | null {
  if (typeof state.sessionPath !== 'string' || !state.sessionPath) return null
  return normalizeProjectPath(state.sessionPath)
}

/** A rename writes the new file and then deletes the old one. So when a listed file is gone, the
 * list can be too old for the new one, and only a new list has it. */
export async function readStateFiles(looks = 3): Promise<AgentSessionState[]> {
  let files: string[]
  try {
    files = (await readdir(AGENT_SESSIONS_DIR)).filter(f => f.endsWith('.json'))
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      console.warn('[agent] failed to read global sessions directory:', e)
    }
    return []
  }

  let gone = false
  const reads = await Promise.all(files.map(async (file) => {
    try {
      const raw = await readFile(join(AGENT_SESSIONS_DIR, file), 'utf-8')
      return JSON.parse(raw) as AgentSessionState
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') gone = true
      else console.warn(`[agent] failed to parse state file ${file}:`, e)
      return null
    }
  }))
  if (gone && looks > 1) return readStateFiles(looks - 1)
  const states = reads.filter((s): s is AgentSessionState => s !== null)
  const byHandle = new Map(states.map((s) => [s.handle, s]))
  return states.map((state) => {
    const parent = state.parentSession && byHandle.get(state.parentSession)
    return state.parentCreatedAt && parent && !isParentOf(parent, state) ? { ...state, parentSession: undefined } : state
  })
}

export async function readSessionsFromStateFiles(project: Pick<Project, 'name' | 'path'>): Promise<AgentSession[]> {
  const sessions: AgentSession[] = []

  for (const state of await readStateFiles()) {
    const sessionPath = getStateSessionPath(state)
    if (!sessionPath || !isPathDescendantOrEqual(sessionPath, project.path)) continue

    const row = toSessionRow(state, project)
    if (row) sessions.push(row)
  }

  return sessions
}

/** The sessions in the path of a project and all that descend from them. One that runs elsewhere
 * keeps its own project; a folder without a project gives its name. */
export async function readSessionTree(project: ProjectRef, projects: ProjectRef[]): Promise<AgentSession[]> {
  const states = (await readStateFiles()).flatMap((state) => {
    const path = getStateSessionPath(state)
    return path ? [{ state, path }] : []
  })
  const inProject = new Set(states.filter(({ path }) => isPathDescendantOrEqual(path, project.path)).map(({ state }) => state.handle))
  const shown = new Set(inProject)
  // The set grows while it is read, so this goes down the whole tree.
  for (const parent of shown) {
    for (const { state } of states) if (state.parentSession === parent) shown.add(state.handle)
  }
  return states.flatMap(({ state, path }) => {
    if (!shown.has(state.handle)) return []
    const home = inProject.has(state.handle) ? project : resolveProjectForPath(path, projects) ?? { name: basename(path), path }
    return toSessionRow(state, home) ?? []
  })
}

export async function readAllSessionsFromStateFiles(projects: Pick<Project, 'name' | 'path'>[]): Promise<AgentSession[]> {
  const all: AgentSession[] = []

  for (const state of await readStateFiles()) {
    const sessionPath = getStateSessionPath(state)
    if (!sessionPath) continue

    const project = resolveProjectForPath(sessionPath, projects)
    if (!project) continue

    const row = toSessionRow(state, project)
    if (row) all.push(row)
  }

  return all
}

function isUsableRow(row: unknown): row is AgentSessionRow {
  if (!row || typeof row !== 'object') return false
  const r = row as AgentSessionRow
  return typeof r.name === 'string' && typeof r.provider === 'string' && VALID_STATUSES.has(r.status)
}

/** The only read that also repairs and deletes state files: display reads must not use
 * `--reconcile`. */
export async function fetchAllSessionsFromCli(
  projects: Pick<Project, 'name' | 'path'>[],
): Promise<AgentSession[]> {
  const data = await runYacoJson(
    ['agent', 'list', '--reconcile', '--all', '--json'],
    YACO_AGENT_STATUS_TIMEOUT_MS,
  )
  if (!Array.isArray(data)) return []

  const known = new Set(projects.map(p => p.name))
  return (data as unknown[]).filter(isUsableRow).filter(row => known.has(row.project))
}

/** Through stdin: as an argument, a text that starts with `-` parses as a flag. */
export async function sendToSession(
  handle: string, message: string, { ifReady = false, draft = false, images = [], conversation }: { ifReady?: boolean; draft?: boolean; images?: string[]; conversation?: string } = {},
): Promise<void> {
  validateSessionName(handle)
  await runYacoJson(
    ['agent', 'send', handle, '--stdin', ...(ifReady ? ['--if-ready'] : []), ...(draft ? ['--draft'] : []), ...(conversation ? ['--conversation', conversation] : []), ...images.flatMap(path => ['--image', path]), '--json'],
    YACO_AGENT_SEND_TIMEOUT_MS + images.length * YACO_AGENT_SEND_IMAGE_TIMEOUT_MS,
    { input: message },
  )
}

export async function interruptAgentSession(handle: string): Promise<{ interrupted: boolean; ended: boolean }> {
  validateSessionName(handle)
  const data = await runYacoJson(
    ['agent', 'interrupt', handle, '--json'],
    YACO_AGENT_SEND_TIMEOUT_MS, // It waits for a send of the same session.
  )
  return data as { interrupted: boolean; ended: boolean }
}

export async function takeBackInput(handle: string, text: string, waiting: boolean): Promise<void> {
  validateSessionName(handle)
  await runYacoJson(['agent', 'take-back', handle, '--stdin', ...(waiting ? ['--waiting'] : []), '--json'], YACO_AGENT_SEND_TIMEOUT_MS, { input: text })
}

export async function closeAgentMenu(handle: string): Promise<void> {
  validateSessionName(handle)
  await runYacoJson(['agent', 'close-menu', handle, '--json'], YACO_AGENT_SEND_TIMEOUT_MS)
}

/** Without a kept list this types into the terminal, so it waits for a send of the same session. */
export async function readModelChoices(handle: string): Promise<unknown> {
  validateSessionName(handle)
  return runYacoJson(['agent', 'model', handle, '--json'], YACO_AGENT_SEND_TIMEOUT_MS)
}

export async function setAgentModel(handle: string, model: string, effort: string): Promise<void> {
  validateSessionName(handle)
  await runYacoJson(['agent', 'model', handle, '--set', model, '--effort', effort, '--json'], YACO_AGENT_SEND_TIMEOUT_MS)
}

export async function continueStoppedSessions(handles: string[]): Promise<void> {
  handles.forEach(validateSessionName)
  await runYacoJson(['agent', 'continue', ...handles, '--json'], YACO_AGENT_CONTINUE_TIMEOUT_MS)
}

export async function answerAgentSession(handle: string, request: { id: unknown; answers?: unknown; decision?: unknown; text?: unknown; row?: unknown; show?: unknown }): Promise<boolean> {
  validateSessionName(handle)
  const data = await runYacoJson(
    ['agent', 'answer', handle, '--stdin', '--json'],
    YACO_AGENT_SEND_TIMEOUT_MS,
    { input: JSON.stringify(request) },
  )
  return (data as { already?: boolean }).already === true
}

/** False: yaco refused, for example because the parent is gone or has unsent text. */
export async function askParentSession(handle: string): Promise<boolean> {
  validateSessionName(handle)
  try {
    await runYacoJson(['agent', 'ask-parent', handle, '--json'], YACO_AGENT_SEND_TIMEOUT_MS)
    return true
  } catch (error) {
    if (error instanceof YacoCommandError) return false
    throw error
  }
}

export async function captureSession(handle: string, lines: number): Promise<string> {
  validateSessionName(handle)
  const data = await runYacoJson(
    ['agent', 'capture', handle, '--lines', String(lines), '--strip-ansi', 'true', '--json'],
    YACO_AGENT_COMMAND_TIMEOUT_MS,
  )
  return (data as { text: string }).text
}

/** `args` come from a chat: they stay after the handle, so that they cannot name another session. */
export async function inspectSessionMessages(handle: string, args: string[]): Promise<string> {
  validateSessionName(handle)
  return spawnOutput(YACO_PATH, ['agent', 'messages', handle, ...args], YACO_AGENT_COMMAND_TIMEOUT_MS)
}

const START_POLL_MS = 50
const OPEN_TIMEOUT_MS = 10_000
/** Longer than the CLI waits for a provider behind a slow login shell. */
const START_TIMEOUT_MS = 45_000
/** From the PID to the input box, with a trust dialog that the CLI answers. */
const INPUT_TIMEOUT_MS = 10_000
const INPUT_POLL_MS = 150

function assertKnownAgentProvider(provider: string): void {
  const catalog = providerCatalog()
  if (catalog.some(p => p.id === provider)) return
  const known = catalog.map(p => p.id).join(', ')
  throw new Error(`unknown agent provider: ${provider}${known ? ` (known: ${known})` : ''}`)
}

const reservedHandles = new Set<string>()

async function isHandleTaken(handle: string): Promise<boolean> {
  if (existsSync(join(AGENT_SESSIONS_DIR, `${handle}.json`))) return true
  return spawnOutput('tmux', ['has-session', '-t', `=${handle}`], YACO_AGENT_COMMAND_TIMEOUT_MS).then(() => true, () => false)
}

async function reserveHandle(name: string): Promise<string> {
  for (let n = 1; ; n++) {
    const handle = n === 1 ? name : `${name}-${n}`
    if (reservedHandles.has(handle)) continue
    reservedHandles.add(handle)
    if (!await isHandleTaken(handle)) return handle
    reservedHandles.delete(handle)
  }
}

type StartedSession = { handle: string; sessionId: string }

/** `started` settles when the state file has the PID of the provider, or the start failed.
 * `takesInput`, after it, waits for the input box: Claude drops what comes while its trust dialog
 * is there. False when another dialog waits for the user. */
type OpenedSession = { handle: string; started: Promise<StartedSession>; takesInput: () => Promise<boolean> }

/** Returns when the state file has the PID; the CLI goes on in the background. */
export async function startAgentSession(...args: Parameters<typeof openAgentSession>): Promise<StartedSession> {
  return (await openAgentSession(...args)).started
}

/** Returns when a terminal can attach, while a login shell still prepares the provider. The handle is
 * chosen here, because other sessions can start in the same folder at the same time. */
export async function openAgentSession(
  provider: string,
  name: string | undefined,
  cwd: string,
  prompt?: string,
  resumeId?: string,
): Promise<OpenedSession> {
  assertKnownAgentProvider(provider)
  if (!existsSync(cwd)) throw new Error(`the folder does not exist: ${cwd}`)
  const requested = name || buildDefaultSessionName(provider)
  validateSessionName(requested)
  const handle = await reserveHandle(requested)
  try {
    return await openWithHandle(provider, handle, cwd, prompt, resumeId)
  } finally {
    reservedHandles.delete(handle)
  }
}

/** The CLI sets `mouse` last, after the options that a client draws by. */
async function hasTerminal(handle: string): Promise<boolean> {
  return spawnOutput('tmux', ['show-options', '-v', '-t', paneTarget(handle), 'mouse'], YACO_AGENT_COMMAND_TIMEOUT_MS)
    .then(value => value.trim() === 'on', () => false)
}

/** Null while neither the input box nor a block is there. */
async function seesInput({ handle, provider, status }: AgentSessionState): Promise<boolean | null> {
  if (status === 'blocked') return false
  return inputBoxOpen(await captureSessionScreen(handle).catch(() => ''), provider) || null
}

/** For a session that already ran, which a resume returns. */
export async function takesInputNow(handle: string): Promise<boolean> {
  const state = await readSessionState(handle)
  return state !== null && await seesInput(state) === true
}

async function openWithHandle(
  provider: string, handle: string, cwd: string, prompt?: string, resumeId?: string,
): Promise<OpenedSession> {
  const args: string[] = ['agent', 'start', provider, '--json']
  if (resumeId) {
    args.push('--resume', resumeId)
  } else if (prompt) {
    args.push(prompt)
  }
  args.push('-n', handle)

  // A server that was started in an agent session has its YACO_AGENT_HANDLE, and that would become
  // the parent of this session.
  const childEnv: NodeJS.ProcessEnv = { ...await buildChildProcessEnv(), YACO_AGENT_SPAWNED_BY: 'user:web' }
  delete childEnv.YACO_AGENT_HANDLE
  const proc = spawn(YACO_PATH, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
    cwd,
    env: childEnv,
  })
  proc.unref()

  let exitCode: number | null = null
  let stderr = ''
  proc.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
  proc.on('error', (err) => { stderr += err.message })
  proc.on('close', (code) => { exitCode = code ?? 1 })

  const poll = async <T>(
    read: () => Promise<AgentSessionState | null>, look: (state: AgentSessionState) => T | null | Promise<T | null>, limitMs: number, pollMs = START_POLL_MS,
  ): Promise<T> => {
    const deadline = Date.now() + limitMs
    while (Date.now() < deadline) {
      if (exitCode !== null && exitCode !== 0) {
        throw new Error(`yaco agent start exit ${exitCode}: ${parseFailure(stderr)?.message ?? stderr}`)
      }
      const state = await read()
      // A start of another process can take the handle after the check. A resume can tell.
      const seen = state && (!resumeId || state.sessionId === resumeId) ? await look(state) : null
      if (seen !== null) return seen
      await sleep(pollMs)
    }
    throw new Error('timeout waiting for session tmux process')
  }

  const { createdAt } = await poll(
    () => readSessionState(handle), async state => (state.pid > 0 || await hasTerminal(handle) ? state : null), OPEN_TIMEOUT_MS,
  )
  let name = handle
  const readRenamed = async (): Promise<AgentSessionState | null> => {
    const state = await readSessionState(name)
    if (state) return state.createdAt === createdAt ? state : null
    const next = await renamedTo(name)
    const moved = next && await readSessionState(next)
    if (!moved || moved.createdAt !== createdAt) return null
    name = next
    return moved
  }
  // The CLI also ends well when it found no PID behind a slow login shell.
  const started = poll(readRenamed, state => (state.pid > 0 || exitCode === 0 ? { handle: name, sessionId: state.sessionId ?? '' } : null), START_TIMEOUT_MS)
  const takesInput = () => poll(readRenamed, seesInput, INPUT_TIMEOUT_MS, INPUT_POLL_MS).catch(() => false)
  return { handle, started, takesInput }
}

export async function closeAgentSession(handle: string): Promise<void> {
  validateSessionName(handle)
  // Before the kill, or the follower polls a dead log until its timeout.
  cancelAgentOutput(handle)
  await runYacoJson(
    ['agent', 'kill', handle, '--json'],
    YACO_AGENT_SEND_TIMEOUT_MS,
  )
}

export async function renameAgentSession(oldHandle: string, newHandle: string): Promise<void> {
  validateSessionName(oldHandle)
  validateSessionName(newHandle)
  await runYacoJson(
    ['agent', 'rename', oldHandle, newHandle, '--json'],
    YACO_AGENT_SEND_TIMEOUT_MS,
  )
}
