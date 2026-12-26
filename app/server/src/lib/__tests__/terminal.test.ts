import { EventEmitter } from 'events'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { uptime } from 'os'
import { join } from 'path'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ESCAPE_UNIT_PREFIX, SERVER_HAS_SESSION } from 'yaco-cli/core/agent/tmux-escape'

const {
  spawnMock,
  tmuxSpawnMock,
  validateSessionNameMock,
} = vi.hoisted(() => ({
  spawnMock: vi.fn(),
  tmuxSpawnMock: vi.fn(),
  validateSessionNameMock: vi.fn(),
}))

/** Everything written to a tmux child's stdin, in call order. */
const tmuxStdin: string[] = []

/** Adapt a `{ status, stdout?, stderr, error? }` verdict from tmuxSpawnMock into the
 *  slice of the ChildProcess surface that terminal.ts consumes. `hang: true`
 *  models a tmux round trip that never comes back, so a test can prove a caller
 *  does not wait for one. */
function fakeTmuxChild(result: { status: number | null; stdout?: string; stderr?: string; error?: Error; hang?: boolean }) {
  const stdout = Object.assign(new EventEmitter(), { setEncoding: vi.fn() })
  const stderr = Object.assign(new EventEmitter(), { setEncoding: vi.fn() })
  const stdin = Object.assign(new EventEmitter(), {
    end: vi.fn((input?: string) => { tmuxStdin.push(String(input ?? '')) }),
  })
  const child = Object.assign(new EventEmitter(), { stdout, stderr, stdin })
  if (result.hang) return child
  queueMicrotask(() => {
    if (result.stdout) stdout.emit('data', result.stdout)
    if (result.stderr) stderr.emit('data', result.stderr)
    if (result.error) child.emit('error', result.error)
    else child.emit('close', result.status)
  })
  return child
}

const aliveTmuxSessions = new Set<string>()
/** The session that a command names, which must be exact. */
function sessionOf(args: string[]): string {
  const [, name] = /^=([^:]+):?$/.exec(args[args.indexOf('-t') + 1]) ?? []
  if (!name) throw new Error(`not an exact target: ${args.join(' ')}`)
  return name
}
/** Every command line handed to `systemd-run`, in call order. */
const escapedSpawns: string[][] = []
/** Whether this process's cgroup is one tmux must be escaped out of. */
let escapeNeeded = false
const TEST_STATE_DIR = join(process.cwd(), '.tmp', 'terminal-test', 'shell-sessions')

function writeShellState(name: string, project = 'workflow'): void {
  mkdirSync(TEST_STATE_DIR, { recursive: true })
  writeFileSync(join(TEST_STATE_DIR, `${name}.json`), JSON.stringify({
    name,
    project,
    cwd: '/tmp/project',
    createdAt: '2026-05-10T00:00:00.000Z',
  }), 'utf-8')
}

vi.mock('yaco-cli/core/agent/tmux-escape', async (importOriginal) => ({
  ...(await importOriginal<typeof import('yaco-cli/core/agent/tmux-escape')>()),
  needsCgroupEscape: () => escapeNeeded,
}))

vi.mock('../pty-spawn', () => ({
  spawnPty: spawnMock,
}))

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  return {
    ...actual,
    execSync: vi.fn(() => 'yaco\n'),
    spawn: (...args: unknown[]) => fakeTmuxChild(tmuxSpawnMock(...args)),
  }
})

vi.mock('../ssh-auth', () => ({
  buildChildProcessEnv: vi.fn(() => ({ PATH: process.env.PATH ?? '' })),
}))

vi.mock('../notify', () => ({ emitRefresh: vi.fn() }))

vi.mock('../clipboard-env', () => ({
  discoverClipboardEnv: vi.fn(() => ({})),
}))

vi.mock('../session-names', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../session-names')>()),
  validateSessionName: validateSessionNameMock,
}))

const {
  attachSession,
  closeShellSession,
  listShellSessions,
  MAX_TERMINAL_TEXT_PASTE_BYTES,
  pasteTextToSession,
  captureSessionText,
  reconcileShellSessionExit,
  startShellSession,
  wasLost,
} = await import('../terminal')
import { emitRefresh } from '../notify'
import { releasePty } from '../pty-io'
import { PtyCapacityError, PTY_SOFT_LIMIT, sweep, __resetForTests as resetPtyCapacity } from '../pty-capacity'

/** Fake node-pty handle whose `emit` reaches only the currently-subscribed
 *  listeners, like node-pty: output emitted while nobody is listening is dropped. */
function createPty() {
  const listeners = new Set<(data: string) => void>()
  return {
    pid: 12345,
    _socket: { destroyed: false },
    destroy: vi.fn(),
    kill: vi.fn(),
    onData: vi.fn((listener: (data: string) => void) => {
      listeners.add(listener)
      return { dispose: () => listeners.delete(listener) }
    }),
    onExit: vi.fn(),
    resize: vi.fn(),
    write: vi.fn(),
    emit: (data: string) => { for (const listener of listeners) listener(data) },
  }
}

describe('attachSession', () => {
  beforeEach(() => {
    process.env.WORKFLOW_SHELL_SESSIONS_DIR = TEST_STATE_DIR
    rmSync(TEST_STATE_DIR, { recursive: true, force: true })
    aliveTmuxSessions.clear()
    tmuxStdin.length = 0
    vi.clearAllMocks()
    resetPtyCapacity()
    escapedSpawns.length = 0
    escapeNeeded = false
    tmuxSpawnMock.mockImplementation((cmd: string, argv: string[]) => {
      let args = argv
      if (cmd === 'systemd-run' && argv[0] === '--version') {
        return { status: 0, stdout: '', stderr: '' }
      }
      if (cmd === 'systemd-run') {
        escapedSpawns.push(argv)
        args = argv.slice(argv.indexOf('tmux') + 1)
      } else {
        expect(cmd).toBe('tmux')
      }
      const [action] = args.filter(arg => arg !== '-u')
      if (action === 'list-sessions') {
        return aliveTmuxSessions.size > 0
          ? { status: 0, stdout: [...aliveTmuxSessions].map(name => `${name}::1767225600:$1:/tmp/project\n`).join(''), stderr: '' }
          : { status: 1, stdout: '', stderr: 'no server running' }
      }
      if (action === 'has-session') {
        const name = sessionOf(args)
        return { status: aliveTmuxSessions.has(name) ? 0 : 1, stdout: '', stderr: '' }
      }
      if (action === 'new-session') {
        const name = args[args.indexOf('-s') + 1]
        if (aliveTmuxSessions.has(name)) {
          return { status: 1, stdout: '', stderr: 'duplicate session' }
        }
        aliveTmuxSessions.add(name)
        return { status: 0, stdout: '', stderr: '' }
      }
      if (action === 'kill-session') {
        const name = sessionOf(args)
        const existed = aliveTmuxSessions.delete(name)
        return { status: existed ? 0 : 1, stdout: '', stderr: existed ? '' : 'no such session' }
      }
      if (action === 'start-server') return { status: 0, stdout: '', stderr: '' }
      if (action === 'if-shell') {
        const name = sessionOf(args)
        return { status: aliveTmuxSessions.has(name) ? 0 : 1, stdout: '', stderr: aliveTmuxSessions.has(name) ? '' : 'no such session' }
      }
      if (action === 'resize-window') {
        const name = sessionOf(args)
        return { status: aliveTmuxSessions.has(name) ? 0 : 1, stdout: '', stderr: aliveTmuxSessions.has(name) ? '' : 'no such session' }
      }
      if (action === 'capture-pane') {
        return { status: 0, stdout: 'line one\nline two\n\n\n', stderr: '' }
      }
      if (action === 'load-buffer' || action === 'paste-buffer' || action === 'delete-buffer') {
        return { status: 0, stdout: '', stderr: '' }
      }
      throw new Error(`unexpected tmux action: ${action}`)
    })
  })

  it('attaches to the tmux session using the handle directly', async () => {
    const proc = createPty()
    spawnMock.mockReturnValue(proc)

    const attached = await attachSession('worker', 120, 40)

    expect(validateSessionNameMock).toHaveBeenCalledWith('worker')
    expect(spawnMock).toHaveBeenCalledWith('tmux', ['attach-session', '-t', '=worker'], expect.objectContaining({
      cols: 120,
      rows: 40,
      name: 'xterm-256color',
    }))
    expect(attached).toBe(proc)
  })

  it('returns without waiting for the post-spawn resize round trip', async () => {
    const proc = createPty()
    spawnMock.mockReturnValue(proc)
    aliveTmuxSessions.add('worker')
    const tmuxImpl = tmuxSpawnMock.getMockImplementation()!
    tmuxSpawnMock.mockImplementation((cmd: string, args: string[]) =>
      args[0] === 'resize-window' ? { status: 0, stderr: '', hang: true } : tmuxImpl(cmd, args),
    )

    // Would time out if attachSession awaited the resize: the browser is waiting
    // for tmux's attach repaint, which must not queue behind a subprocess.
    const attached = await attachSession('worker', 120, 40)
    expect(attached).toBe(proc)

    // Resize + the window-size policy restore ride ONE tmux client: a second
    // invocation would put another ~30ms subprocess (and another ordering surface)
    // on the attach path.
    const resizeCalls = tmuxSpawnMock.mock.calls.filter(([, args]) => (args as string[])[0] === 'resize-window')
    expect(resizeCalls).toHaveLength(1)
    expect(resizeCalls[0][1]).toEqual([
      'resize-window', '-t', '=worker:', '-x', '120', '-y', '40', ';',
      'set-option', '-t', '=worker:', 'window-size', 'latest',
    ])
  })

  it('uses a namespace import for node-pty so tsx/ESM gets a real spawn function', async () => {
    const source = readFileSync(join(__dirname, '..', 'pty-spawn.ts'), 'utf-8')
    expect(source).toMatch(/import \* as nodePty from 'node-pty'/)
  })

  it('starts shell sessions as YACO-managed tmux sessions', async () => {
    const shellName = await startShellSession('/tmp/project', 'workflow', 'shell-1')

    expect(shellName).toBe('shell-1')
    expect(spawnMock).not.toHaveBeenCalled()
    expect(tmuxSpawnMock).toHaveBeenCalledWith('tmux', [
      'new-session',
      '-d',
      '-s',
      'shell-1',
      '-c',
      '/tmp/project',
      expect.stringContaining('-li'),
    ], expect.objectContaining({ env: expect.anything() }))
    expect(await listShellSessions([])).toEqual([
      {
        name: 'shell-1',
        provider: 'shell',
        status: 'idle',
        project: 'workflow',
        createdAt: expect.any(String),
      },
    ])
  })

  it('gives tmux the folder as plain text, not as a format', async () => {
    await startShellSession('/tmp/a#(id) #{pid};', 'workflow', 'shell-1')

    const args = tmuxSpawnMock.mock.calls.map(call => call[1] as string[]).find(([command]) => command === 'new-session')!
    expect(args[args.indexOf('-c') + 1]).toBe('/tmp/a##(id) ##{pid}\\;')
  })

  it('keeps a new shell session that is listed while tmux starts it', async () => {
    const answer = tmuxSpawnMock.getMockImplementation()!
    let listed: Promise<unknown> | undefined
    tmuxSpawnMock.mockImplementation((...call: unknown[]) => {
      if ((call[1] as string[])[0] === 'new-session') listed = listShellSessions([])
      return answer(...call)
    })
    await startShellSession('/tmp/project', 'workflow', 'shell-1')
    await listed
    expect(await listShellSessions([])).toHaveLength(1)
  })

  it('configures YACO-managed shell sessions in one tmux invocation', async () => {
    const shellName = await startShellSession('/tmp/project', 'workflow', 'shell-1')

    expect(tmuxSpawnMock).toHaveBeenCalledWith('tmux', [
      ...SERVER_HAS_SESSION, ';',
      'set-option', '-t', `=${shellName}:`, 'mouse', 'on', ';',
      'set-option', '-t', `=${shellName}:`, 'status', 'off', ';',
      'set-option', '-t', `=${shellName}:`, 'window-size', 'latest',
    ], expect.objectContaining({ env: expect.anything() }))
    expect(tmuxSpawnMock.mock.calls.filter(([, args]) => (args as string[])[0] === 'if-shell')).toHaveLength(1)
  })

  it('reattaches shell sessions through tmux attach clients', async () => {
    const proc = createPty()
    spawnMock.mockReturnValue(proc)

    const shellName = await startShellSession('/tmp/project', 'workflow', 'shell-1')
    tmuxSpawnMock.mockClear()
    const attached = await attachSession(shellName, 80, 24)

    expect(tmuxSpawnMock).toHaveBeenCalledWith('tmux', [
      ...SERVER_HAS_SESSION, ';',
      'set-option', '-t', `=${shellName}:`, 'mouse', 'on', ';',
      'set-option', '-t', `=${shellName}:`, 'status', 'off', ';',
      'set-option', '-t', `=${shellName}:`, 'window-size', 'latest',
    ], expect.objectContaining({ env: expect.anything() }))
    expect(spawnMock).toHaveBeenCalledWith('tmux', ['attach-session', '-t', '=shell-1'], expect.objectContaining({
      cols: 80,
      rows: 24,
      name: 'xterm-256color',
    }))
    expect(attached).toBe(proc)

    releasePty(attached)

    expect(proc.destroy).toHaveBeenCalled()
    expect(aliveTmuxSessions.has(shellName)).toBe(true)
  })

  it('closes managed shell sessions by killing tmux and removing state', async () => {
    const shellName = await startShellSession('/tmp/project', 'workflow', 'shell-1')
    await closeShellSession(shellName)

    expect(aliveTmuxSessions.has(shellName)).toBe(false)
    expect(await listShellSessions([])).toEqual([])
  })

  it('does not close arbitrary tmux sessions without workflow shell state', async () => {
    aliveTmuxSessions.add('shell-1')

    expect(await closeShellSession('shell-1')).toBe(false)
    expect(aliveTmuxSessions.has('shell-1')).toBe(true)
  })

  it('prunes stale shell state when tmux session is gone', async () => {
    await startShellSession('/tmp/project', 'workflow', 'shell-1')
    aliveTmuxSessions.delete('shell-1')

    expect(await listShellSessions([])).toEqual([])
    expect(await closeShellSession('shell-1')).toBe(false)
  })

  it('reconciles a managed shell when its tmux attach exits after shell exit', async () => {
    const shellName = await startShellSession('/tmp/project', 'workflow', 'shell-1')
    aliveTmuxSessions.delete(shellName)

    expect(await reconcileShellSessionExit(shellName)).toBe(true)
    expect(emitRefresh).toHaveBeenCalledExactlyOnceWith('sessions')
    expect(await listShellSessions([])).toEqual([])
  })

  it('keeps managed shell state when a tmux attach exits but the session still lives', async () => {
    const shellName = await startShellSession('/tmp/project', 'workflow', 'shell-1')

    expect(await reconcileShellSessionExit(shellName)).toBe(false)
    expect(emitRefresh).not.toHaveBeenCalled()
    expect(await listShellSessions([])).toEqual([
      {
        name: shellName,
        provider: 'shell',
        status: 'idle',
        project: 'workflow',
        createdAt: expect.any(String),
      },
    ])
  })

  it('keeps shell state when tmux existence check fails', async () => {
    writeShellState('shell-1')
    tmuxSpawnMock.mockImplementation((cmd: string, args: string[]) => {
      if (args.includes('list-sessions')) {
        return { status: null, stdout: '', stderr: '', error: new Error('tmux unavailable') }
      }
      throw new Error(`unexpected tmux action: ${args[0]}`)
    })

    expect(await listShellSessions([])).toEqual([
      {
        name: 'shell-1',
        provider: 'shell',
        status: 'idle',
        project: 'workflow',
        createdAt: expect.any(String),
      },
    ])
    expect(readFileSync(join(TEST_STATE_DIR, 'shell-1.json'), 'utf-8')).toContain('shell-1')
  })

  it('throws instead of removing state when closing with unknown tmux state', async () => {
    writeShellState('shell-1')
    tmuxSpawnMock.mockImplementation((cmd: string, args: string[]) => {
      expect(cmd).toBe('tmux')
      if (args[0] === 'has-session') {
        return { status: 2, stdout: '', stderr: 'socket unavailable' }
      }
      throw new Error(`unexpected tmux action: ${args[0]}`)
    })

    await expect(closeShellSession('shell-1')).rejects.toThrow(/Cannot determine/)
    expect(readFileSync(join(TEST_STATE_DIR, 'shell-1.json'), 'utf-8')).toContain('shell-1')
  })

  it('does not say that a session exists when there is no tmux', async () => {
    tmuxSpawnMock.mockImplementation(() => ({ status: null, error: new Error('spawn tmux ENOENT') }))

    await expect(startShellSession('/tmp/project', 'workflow')).rejects.toThrow('tmux does not answer')
  })

  it.skipIf(process.platform !== 'linux')('founds the tmux server outside this service cgroup', async () => {
    // Unescaped, the server is a child of yaco-server.service and dies with the
    // unit — `systemctl restart`, or a systemd-oomd kill, SIGKILLs the whole
    // cgroup and takes every agent session in it down.
    escapeNeeded = true

    await startShellSession('/tmp/project', 'workflow', 'shell-1')

    expect(escapedSpawns).toHaveLength(1)
    const [escaped] = escapedSpawns
    const flags = escaped.slice(0, escaped.indexOf('tmux'))
    expect(flags).toContain('--scope')
    expect(flags.some(f => f.startsWith(`--unit=${ESCAPE_UNIT_PREFIX}`))).toBe(true)
    expect(escaped.slice(escaped.indexOf('tmux'))).toContain('start-server')
  })

  it('leaves a running server alone — the escape is the founder\'s job', async () => {
    // The session is forked by the running server into its cgroup regardless of
    // ours, so a second scope would only hold an exiting client.
    escapeNeeded = true
    aliveTmuxSessions.add('shell-0')

    await startShellSession('/tmp/project', 'workflow', 'shell-1')

    expect(escapedSpawns).toEqual([])
  })

  it('cleans state when tmux creation fails after prewriting ownership', async () => {
    tmuxSpawnMock.mockImplementation((cmd: string, args: string[]) => {
      expect(cmd).toBe('tmux')
      if (args[0] === 'has-session') {
        return { status: 1, stdout: '', stderr: '' }
      }
      if (args[0] === 'start-server') return { status: 0, stdout: '', stderr: '' }
      if (args[0] === 'new-session') {
        return { status: 1, stdout: '', stderr: 'new failed' }
      }
      if (args.includes('list-sessions')) {
        return { status: 1, stdout: '', stderr: 'no server running' }
      }
      throw new Error(`unexpected tmux action: ${args[0]}`)
    })

    await expect(startShellSession('/tmp/project', 'workflow', 'shell-1')).rejects.toThrow(/new failed/)
    expect(await listShellSessions([])).toEqual([])
  })

  it('removes state files whose basename does not match the embedded name', async () => {
    mkdirSync(TEST_STATE_DIR, { recursive: true })
    writeFileSync(join(TEST_STATE_DIR, 'shell-1.json'), JSON.stringify({
      name: 'shell-2',
      project: 'workflow',
      cwd: '/tmp/project',
      createdAt: '2026-05-10T00:00:00.000Z',
    }), 'utf-8')
    aliveTmuxSessions.add('shell-2')

    expect(await listShellSessions([])).toEqual([])
  })

  it('skips live tmux names when allocating shell handles', async () => {
    aliveTmuxSessions.add('shell-1')

    expect(await startShellSession('/tmp/project', 'workflow')).toBe('shell-2')
  })

  it('destroys tmux attach processes on release', async () => {
    const proc = createPty()
    spawnMock.mockReturnValue(proc)
    const attached = await attachSession('worker', 80, 24)
    releasePty(attached)

    expect(proc.destroy).toHaveBeenCalled()
  })

  it('rejects tmux attaches under pressure without calling pty.spawn', async () => {
    await sweep({ sampler: async () => PTY_SOFT_LIMIT })

    await expect(attachSession('worker', 80, 24)).rejects.toThrow(PtyCapacityError)
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('reattaching to shell sessions uses the same pressure gate as other tmux attaches', async () => {
    const shellName = await startShellSession('/tmp/project', 'workflow', 'shell-p')

    await sweep({ sampler: async () => PTY_SOFT_LIMIT })
    spawnMock.mockClear()

    await expect(attachSession(shellName, 80, 24)).rejects.toThrow(PtyCapacityError)
    expect(spawnMock).not.toHaveBeenCalled()
    await closeShellSession(shellName)
  })

  it('pastes terminal text through a tmux bracketed paste buffer without submitting', async () => {
    await pasteTextToSession('worker', 'hello\nworld')

    const loadCall = tmuxSpawnMock.mock.calls.find(([, args]) => args[0] === 'load-buffer')
    expect(loadCall).toBeDefined()
    const bufferName = loadCall![1][loadCall![1].indexOf('-b') + 1]
    expect(bufferName).toMatch(/^yaco-/)
    expect(tmuxStdin).toContain('hello\nworld')

    expect(tmuxSpawnMock).toHaveBeenCalledWith('tmux', [
      'paste-buffer',
      '-p',
      '-t',
      '=worker:',
      '-b',
      bufferName,
    ], expect.objectContaining({ env: expect.anything() }))
    expect(tmuxSpawnMock).toHaveBeenCalledWith('tmux', [
      'delete-buffer',
      '-b',
      bufferName,
    ], expect.objectContaining({ env: expect.anything() }))
    expect(tmuxSpawnMock.mock.calls.some(([, args]) => args[0] === 'send-keys')).toBe(false)
  })

  it('rejects oversized terminal text paste payloads before invoking tmux', async () => {
    await expect(pasteTextToSession('worker', 'x'.repeat(MAX_TERMINAL_TEXT_PASTE_BYTES + 1))).rejects.toThrow(/exceeds/)
    expect(tmuxSpawnMock).not.toHaveBeenCalled()
  })

  it('captures joined pane text with scrollback and drops trailing blank lines', async () => {
    await expect(captureSessionText('worker', 500)).resolves.toBe('line one\nline two')
    expect(tmuxSpawnMock).toHaveBeenCalledWith('tmux', [
      'capture-pane', '-p', '-J', '-S', '-500', '-t', '=worker:',
    ], expect.anything())
  })

  it('surfaces a failed capture instead of returning empty text', async () => {
    tmuxSpawnMock.mockImplementationOnce(() => ({ status: 1, stdout: '', stderr: "can't find session" }))
    await expect(captureSessionText('gone', 10)).rejects.toThrow(/can't find session/)
  })
})

describe('a session that is gone was lost', () => {
  const ago = (seconds: number) => Date.now() - seconds * 1000
  let server: { startedAt: number; sessions: string[] }
  const setServer = (sessions: string[], startedAt = 0) => { server = { startedAt, sessions } }
  beforeEach(() => {
    tmuxSpawnMock.mockImplementation((_: string, args: string[]) => {
      if (server.sessions.length === 0) return { status: 1, stderr: 'no server running' }
      if (args.includes('display-message')) return { status: 0, stdout: `${Math.floor(server.startedAt / 1000)}\n` }
      return { status: 0, stdout: server.sessions.map((name, i) => `${name}:1:1:$${i}:/\n`).join('') }
    })
  })

  it('with a tmux server that had several', async () => {
    setServer(['a', 'b'])
    await listShellSessions([])
    setServer([])
    expect(await wasLost(ago(60))).toBe(true)
  })

  it('not when it was the last one, whose end also ends the tmux server', async () => {
    setServer(['a', 'b'])
    await listShellSessions([])
    setServer(['b'])
    await listShellSessions([])
    setServer([])
    expect(await wasLost(Date.now())).toBe(false)
  })

  it('when the machine started after it', async () => {
    setServer(['b'])
    await listShellSessions([])
    setServer([])
    expect(await wasLost(ago(uptime() + 60))).toBe(true)
  })

  it('when it is older than the tmux server, for an hour', async () => {
    setServer(['x'], ago(60))
    expect(await wasLost(ago(120))).toBe(true)
    expect(await wasLost(ago(62)), 'the one that founded this server').toBe(false)
    expect(await wasLost(ago(30))).toBe(false)
    setServer(['x'], ago(3700))
    expect(await wasLost(ago(3900))).toBe(false)
  })
})
