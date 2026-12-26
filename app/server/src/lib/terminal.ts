import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import { readFile } from 'fs/promises'
import { setTimeout as sleep } from 'timers/promises'
import { uptime } from 'os'
import { join } from 'path'
import { AGENT_SESSIONS_DIR, TMUX_NEW_SESSION_TIMEOUT_MS } from './constants'
import { emitRefresh } from './notify'
import { run, type RunResult } from './run'
import { SESSION_NAME_RE, validateSessionName } from './session-names'
import { agentTarget, readSessionState, renamedTo } from './session-state'
import { buildChildProcessEnv } from './ssh-auth'
import { discoverClipboardEnv } from './clipboard-env'
import { assertCanSpawn } from './pty-capacity'
import { clientName, type Pty } from './pty-io'
import { spawnPty } from './pty-spawn'
import { shellSessionsDir } from 'yaco-cli/core/paths'
import { resolveProjectForPath, type ProjectRef } from 'yaco-cli/core/agent'
import { cgroupEscapeArgv, cgroupLeaf, LIST_SESSIONS, needsCgroupEscape, paneTarget, parseSessions, SERVER_HAS_SESSION, START_SERVER, tmuxFolder, type TmuxSession } from 'yaco-cli/core/agent/tmux-escape'

export const MAX_TERMINAL_TEXT_PASTE_BYTES = 1_000_000

/** The window follows the client that was active last, so it fits the device in use. */
const WINDOW_SIZE_POLICY = 'latest'

export type TerminalTextPasteErrorCode = 'too-large' | 'tmux-failed'

export class TerminalTextPasteError extends Error {
  code: TerminalTextPasteErrorCode

  constructor(code: TerminalTextPasteErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

export interface ShellSessionSummary {
  name: string
  provider: 'shell'
  status: 'idle'
  project: string
  createdAt: string
  /** A tmux session that yaco did not start. */
  unmanaged?: true
}

interface ShellSession {
  name: string
  project: string
  cwd: string
  createdAt: string
}

type TmuxSessionState = 'live' | 'missing' | 'unknown'

function getShellSessionsDir(): string {
  return process.env.WORKFLOW_SHELL_SESSIONS_DIR || shellSessionsDir()
}

function shellStatePath(name: string): string {
  validateSessionName(name)
  return join(getShellSessionsDir(), `${name}.json`)
}

function tmuxPaneTarget(name: string): string {
  validateSessionName(name)
  return paneTarget(name)
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function parseShellState(raw: string): ShellSession | null {
  try {
    const parsed = JSON.parse(raw) as Partial<ShellSession>
    if (
      typeof parsed.name !== 'string' ||
      typeof parsed.project !== 'string' ||
      typeof parsed.cwd !== 'string' ||
      typeof parsed.createdAt !== 'string'
    ) {
      return null
    }
    validateSessionName(parsed.name)
    return {
      name: parsed.name,
      project: parsed.project,
      cwd: parsed.cwd,
      createdAt: parsed.createdAt,
    }
  } catch {
    return null
  }
}

function removeShellState(name: string): void {
  try {
    unlinkSync(shellStatePath(name))
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') throw e
  }
}

function readShellState(name: string): ShellSession | null {
  try {
    return parseShellState(readFileSync(shellStatePath(name), 'utf-8'))
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') throw e
    return null
  }
}

function readShellStates(): ShellSession[] {
  const dir = getShellSessionsDir()
  if (!existsSync(dir)) return []

  const states: ShellSession[] = []
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json')) continue
    const path = join(dir, file)
    let raw: string
    try {
      raw = readFileSync(path, 'utf-8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        console.warn(`[terminal] failed to read shell state ${file}:`, e)
      }
      continue
    }
    const state = parseShellState(raw)
    if (!state || file !== `${state.name}.json`) {
      try {
        unlinkSync(path)
      } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          console.warn(`[terminal] failed to remove invalid shell state ${file}:`, e)
        }
      }
      continue
    }
    states.push(state)
  }
  return states
}

function writeShellState(state: ShellSession): void {
  mkdirSync(getShellSessionsDir(), { recursive: true })
  const path = shellStatePath(state.name)
  const tmpPath = `${path}.${process.pid}.tmp`
  writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf-8')
  renameSync(tmpPath, path)
}

/** Not synchronous: that would stop the output of every other terminal for the time of the call. */
function tmux(args: string[], env?: NodeJS.ProcessEnv, input?: string, timeoutMs?: number): Promise<RunResult> {
  return run('tmux', args, { env, input, timeoutMs })
}

// The tmux server keeps the environment of its start, which has no DISPLAY below a systemd service,
// and then xclip does not work. This helps only processes that start later.
let pushedClipboardEnvToTmux = false
async function pushClipboardEnvToTmux(): Promise<void> {
  if (pushedClipboardEnvToTmux) return
  const clip = discoverClipboardEnv()
  if (!clip.DISPLAY || !clip.XAUTHORITY) return
  const env = await buildChildProcessEnv()
  for (const [k, v] of Object.entries(clip)) {
    if (!v) continue
    const result = await tmux(['set-environment', '-g', k, v], env)
    if (result.status !== 0) {
      console.warn(`[terminal] tmux set-environment -g ${k} failed: ${result.stderr.trim() || `exit ${result.status}`}`)
      return
    }
  }
  pushedClipboardEnvToTmux = true
}

async function checkTmuxSession(name: string): Promise<TmuxSessionState> {
  const result = await tmux(['has-session', '-t', tmuxPaneTarget(name)])
  if (result.error) {
    console.warn(`[terminal] tmux has-session failed for ${name}: ${result.error.message}`)
    return 'unknown'
  }
  if (result.status === 0) return 'live'
  if (result.status === 1) return 'missing'

  console.warn(`[terminal] tmux has-session returned ${result.status} for ${name}: ${result.stderr.trim()}`)
  return 'unknown'
}

async function cgroupEscapeNeeded(): Promise<boolean> {
  if (process.platform !== 'linux') return false
  try {
    if (!needsCgroupEscape(cgroupLeaf(await readFile('/proc/self/cgroup', 'utf-8')))) return false
    const { status, timedOut } = await run('systemd-run', ['--version'])
    return status === 0 || timedOut === true
  } catch {
    return false
  }
}

/** A tmux server that starts in the cgroup of this service dies with it, and all agent sessions
 * too. Only the call that starts the server needs the escape. -> See: `START_SERVER` */
async function newTmuxSession(args: string[], env: NodeJS.ProcessEnv): Promise<void> {
  const sessions = await tmux(['list-sessions'], env)
  if (sessions.error) throw sessions.error
  const isFirst = sessions.status !== 0
  if (isFirst) {
    const [command, ...rest] = [...(await cgroupEscapeNeeded() ? cgroupEscapeArgv() : []), 'tmux', ...START_SERVER]
    const result = await run(command, rest, { env, timeoutMs: TMUX_NEW_SESSION_TIMEOUT_MS })
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error(`tmux start-server failed: ${result.stderr.trim() || `exit ${result.status}`}`)
  }
  try {
    await runTmux(args, env, undefined, TMUX_NEW_SESSION_TIMEOUT_MS)
  } finally {
    // Without it, an empty server stays: no reason to refuse the session.
    if (isFirst) await tmux(SERVER_HAS_SESSION, env)
  }
}

async function runTmux(args: string[], env?: NodeJS.ProcessEnv, input?: string, timeoutMs?: number): Promise<string> {
  const result = await tmux(args, env, input, timeoutMs)
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`tmux ${args[0]} failed: ${result.stderr.trim() || `exit ${result.status}`}`)
  }
  return result.stdout
}

export async function pasteTextToSession(sessionName: string, text: string): Promise<void> {
  validateSessionName(sessionName)
  if (!text) return

  const byteLength = Buffer.byteLength(text, 'utf-8')
  if (byteLength > MAX_TERMINAL_TEXT_PASTE_BYTES) {
    throw new TerminalTextPasteError(
      'too-large',
      `Terminal paste exceeds ${MAX_TERMINAL_TEXT_PASTE_BYTES} bytes (got ${byteLength})`,
    )
  }

  const bufferName = `yaco-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
  try {
    await runTmux(['load-buffer', '-b', bufferName, '-'], undefined, text)
    try {
      await runTmux(['paste-buffer', '-p', '-t', tmuxPaneTarget(sessionName), '-b', bufferName])
    } finally {
      const cleanup = await tmux(['delete-buffer', '-b', bufferName])
      if (cleanup.status !== 0) {
        console.warn(`[terminal] failed to delete tmux paste buffer ${bufferName}: ${cleanup.stderr.trim() || `exit ${cleanup.status}`}`)
      }
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    throw new TerminalTextPasteError('tmux-failed', message)
  }
}

export async function captureSessionScreen(sessionName: string): Promise<string> {
  return runTmux(['capture-pane', '-p', '-e', '-t', await agentTarget(sessionName)])
}

/** `-J` joins the lines that tmux has wrapped. */
export async function captureSessionText(sessionName: string, lines: number): Promise<string> {
  return (await runTmux(['capture-pane', '-p', '-J', '-S', `-${lines}`, '-t', tmuxPaneTarget(sessionName)])).trimEnd()
}

/** One tmux call for all options: each one costs about 30 ms, and an attach waits for this. */
async function configureShellTmuxSession(name: string): Promise<void> {
  const target = tmuxPaneTarget(name)
  try {
    await runTmux([
      'set-option', '-t', target, 'mouse', 'on', ';',
      'set-option', '-t', target, 'status', 'off', ';',
      'set-option', '-t', target, 'window-size', WINDOW_SIZE_POLICY,
    ])
  } catch (e) {
    console.warn(`[terminal] failed to configure tmux session ${name}:`, e)
  }
}

async function nextShellSessionName(): Promise<string> {
  let index = 1
  while (await checkTmuxSession(`shell-${index}`) === 'live') index += 1
  return `shell-${index}`
}

/** The sessions of the tmux server, or null when it does not tell. */
async function listTmuxSessions(): Promise<TmuxSession[] | null> {
  const result = await tmux(LIST_SESSIONS)
  if (result.status === 0) {
    const sessions = parseSessions(result.stdout)
    lastCount = sessions.length || lastCount
    return sessions
  }
  if (result.status === 1) return [] // No server.
  console.warn(`[terminal] tmux list-sessions failed: ${result.error?.message ?? result.stderr.trim()}`)
  return null
}

/** Of the last tmux server that had sessions. */
let lastCount = 0
/** A session gets its time before the tmux server that it founds. */
const FOUNDING_MS = 10_000
/** A recovery of 80 agents takes 5 to 20 minutes, and up to an hour when it waits for memory. */
const COME_BACK_MS = 60 * 60_000

/** For a session that is gone: its tmux server or the machine ended, so something can bring it
 * back. A tmux server also ends with its last session: with several of them it did not. */
export async function wasLost(createdAt: number): Promise<boolean> {
  const { status, stdout } = await tmux(['display-message', '-p', '#{start_time}'])
  if (status !== 0) return lastCount > 1 || createdAt < Date.now() - uptime() * 1000
  const startedAt = Number(stdout) * 1000
  return createdAt + FOUNDING_MS < startedAt && Date.now() - startedAt < COME_BACK_MS
}

/** An agent that the user started in a shell has a row of its own, if it is in a project. */
async function hasAgentRow(name: string, projects: ProjectRef[]): Promise<boolean> {
  const state = await readSessionState(name)
  return state !== null && resolveProjectForPath(state.sessionPath, projects) !== null
}

export async function listShellSessions(projects: ProjectRef[]): Promise<ShellSessionSummary[]> {
  const states = readShellStates() // Before tmux: a new shell gets its state after its session.
  const sessions = await listTmuxSessions()
  const live = new Set(sessions?.map(({ name }) => name))

  const rows: ShellSessionSummary[] = []
  for (const { name, project, createdAt } of states) {
    if (sessions !== null && !live.has(name)) removeShellState(name)
    else if (!await hasAgentRow(name, projects)) rows.push({ name, provider: 'shell', status: 'idle', project, createdAt })
  }
  for (const { name, path, hidden, createdAt } of sessions ?? []) {
    const isKnown = hidden || existsSync(join(AGENT_SESSIONS_DIR, `${name}.json`)) || existsSync(join(getShellSessionsDir(), `${name}.json`))
    if (isKnown || !SESSION_NAME_RE.test(name)) continue
    const project = resolveProjectForPath(path, projects)?.name
    if (project) rows.push({ name, provider: 'shell', status: 'idle', project, createdAt, unmanaged: true })
  }
  return rows
}

export async function startShellSession(cwd: string, project: string, requestedName?: string): Promise<string> {
  const name = requestedName?.trim() || await nextShellSessionName()
  validateSessionName(name)

  const existingState = readShellState(name)
  const tmuxState = await checkTmuxSession(name)

  if (existingState && tmuxState === 'missing') {
    removeShellState(name)
  }

  if (tmuxState === 'live') throw new Error(`Session already exists: ${name}`)
  if (tmuxState === 'unknown') throw new Error('tmux does not answer. `yaco doctor` reports if it is installed')

  const shell = process.env.SHELL ?? 'bash'
  // The tmux server keeps the npm variables of its own start, so only the shell itself can remove
  // them. `unset` rejects names such as `npm_package_bin_yaco-app`. A login shell also gets
  // SSH_AUTH_SOCK from the profile.
  const shellCmd =
    `unset $(env | awk -F= '$1 ~ /^npm_(config|lifecycle|package)_[A-Za-z0-9_]*$/{print $1}'); ` +
    `exec ${shellQuote(shell)} -li`
  await newTmuxSession([
    'new-session',
    '-d',
    '-s',
    name,
    '-c',
    tmuxFolder(cwd),
    shellCmd,
  ], await buildChildProcessEnv())
  // After tmux has the session: a session list removes a state without one.
  writeShellState({
    name,
    project,
    cwd,
    createdAt: new Date().toISOString(),
  })

  await configureShellTmuxSession(name)
  return name
}

/** False when it is no shell of the app, unless `anyShell`. */
export async function closeShellSession(name: string, anyShell = false): Promise<boolean> {
  validateSessionName(name)
  if (!anyShell && !readShellState(name)) return false

  const tmuxState = await checkTmuxSession(name)
  if (tmuxState === 'live') {
    await runTmux(['kill-session', '-t', tmuxPaneTarget(name)])
  } else if (tmuxState === 'unknown') {
    throw new Error(`Cannot determine tmux session state: ${name}`)
  }
  removeShellState(name)
  return true
}

export async function reconcileShellSessionExit(name: string): Promise<boolean> {
  validateSessionName(name)
  const state = readShellState(name)
  if (!state) return false

  if (await checkTmuxSession(name) !== 'missing') return false

  removeShellState(name)
  emitRefresh('sessions')
  return true
}

/** The name to attach to: a page can still have the one from before a rename. */
export async function currentSessionName(name: string): Promise<string> {
  return await checkTmuxSession(name) === 'missing' ? await renamedTo(name) ?? name : name
}

/** Else only its client ended: a detach, or a rename during the attach. */
export async function hasSessionEnded(name: string): Promise<boolean> {
  return await checkTmuxSession(name) === 'missing' && await renamedTo(name) === null
}

export async function attachSession(sessionName: string, cols: number, rows: number): Promise<Pty> {
  validateSessionName(sessionName)
  assertCanSpawn()
  await pushClipboardEnvToTmux()
  if (readShellState(sessionName)) await configureShellTmuxSession(sessionName)

  const env = await buildChildProcessEnv()

  const proc = spawnPty('tmux', ['attach-session', '-t', `=${sessionName}`], {
    name: 'xterm-256color',
    cols,
    rows,
    env,
  })

  // NOTHING may be awaited between the spawn and the return: node-pty drops output without a
  // listener, and the terminal stays blank without the repaint that tmux sends at the attach.

  // A new client is not always "latest" before the user types. `resize-window` sets `window-size`
  // to `manual`, so the policy goes back in the same call. Not awaited: the browser waits for the
  // repaint.
  void runTmux([
    'resize-window', '-t', tmuxPaneTarget(sessionName), '-x', String(cols), '-y', String(rows), ';',
    'set-option', '-t', tmuxPaneTarget(sessionName), 'window-size', WINDOW_SIZE_POLICY,
  ]).catch((e: unknown) => {
    // The policy may not be back: then the window has a fixed size until the next attach.
    console.warn(`[terminal] failed to resize window / restore sizing policy for ${sessionName}:`, e)
  })

  return proc
}

const ATTACH_WAIT_MS = 5000

/** A hidden terminal stays the "latest" client of tmux, and another device would have its size. tmux
 * still uses the size of a client with the flag when no other client is there. */
export async function setSizeIgnored(proc: Pty, isIgnored: boolean): Promise<boolean> {
  const end = Date.now() + ATTACH_WAIT_MS
  for (let client = clientName(proc); client; client = clientName(proc)) {
    try {
      await runTmux(['refresh-client', '-t', client, '-f', isIgnored ? 'ignore-size' : '!ignore-size'])
      return true
    } catch (e) {
      if (Date.now() > end) {
        console.warn(`[terminal] cannot change the part of ${client} in the window size:`, e)
        return false
      }
      await sleep(100) // tmux does not know a client that still attaches.
    }
  }
  return false
}
