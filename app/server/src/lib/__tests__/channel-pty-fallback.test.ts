import { afterAll, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const { homeDir, captureSession, sendToSession } = vi.hoisted(() => ({
  homeDir: { value: '' },
  captureSession: vi.fn(),
  sendToSession: vi.fn(async () => undefined),
}))

vi.mock('node:os', async (orig) => {
  const actual = await orig<typeof import('node:os')>()
  return { ...actual, homedir: () => homeDir.value, tmpdir: actual.tmpdir }
})

vi.mock('../agent', async (orig) => {
  const actual = await orig<typeof import('../agent')>()
  return { ...actual, captureSession, sendToSession }
})

vi.mock('../channels/agent-output', async (orig) => {
  const actual = await orig<typeof import('../channels/agent-output')>()
  return { ...actual, startTurn: vi.fn(async () => null) }
})

vi.mock('../channels/pty-tap', () => ({
  acquireTap: vi.fn(async () => undefined),
  releaseTap: vi.fn(async () => undefined),
  hasTap: vi.fn(() => true),
  recordOffset: vi.fn(() => 0),
  sliceFromOffset: vi.fn(() => ({ text: '', truncated: false })),
  waitForQuiet: vi.fn(async () => ({ quiet: true })),
}))

homeDir.value = await mkdtemp(join(tmpdir(), 'channel-pty-fallback-'))
const originalHome = process.env.HOME
const originalYacoHome = process.env.YACO_HOME
process.env.HOME = homeDir.value
process.env.YACO_HOME = join(homeDir.value, '.yaco')

const projectPath = join(homeDir.value, 'quant')
const yacoHome = join(homeDir.value, '.yaco')
await mkdir(join(yacoHome, 'sessions'), { recursive: true })
await mkdir(projectPath, { recursive: true })
await writeFile(join(yacoHome, 'projects.json'), JSON.stringify([
  { id: 'quant', path: projectPath },
]))
await writeFile(join(yacoHome, 'sessions', 'flight.json'), JSON.stringify({
  handle: 'flight',
  provider: 'codex',
  sessionPath: projectPath,
  pid: 1234,
  sessionId: 'unresolvable-id',
  status: 'idle',
  createdAt: '2026-08-13T20:39:47.221Z',
}))

const { createRouter } = await import('../channels/router')
const { acquireTap, hasTap } = await import('../channels/pty-tap')
const { createBindingStore } = await import('../channels/state')

afterAll(async () => {
  process.env.HOME = originalHome
  process.env.YACO_HOME = originalYacoHome
  await rm(homeDir.value, { recursive: true, force: true })
})

describe('channel PTY fallback', () => {
  it('replies from the rendered Codex pane instead of forwarding repaint bytes', async () => {
    captureSession.mockResolvedValue([
      '› hhi',
      '',
      '• Hi! What would you like to work on?',
      '',
      '› Improve documentation in @filename',
      '',
      '  quant · main · Context 97% left · gpt-5.6-sol medium · Full Access',
    ].join('\n'))

    const store = createBindingStore('pty-fallback-test')
    await store.addSession('chat', {
      project: 'quant',
      session: 'flight',
      boundAt: '2026-08-13T20:39:47.221Z',
    })
    const router = createRouter(store)
    let resolveReply!: (text: string) => void
    const reply = new Promise<string>((resolve) => { resolveReply = resolve })
    await router.handleMessage({ conversationId: 'chat' }, 'hhi', async (message) => {
      if (message.kind === 'text') resolveReply(message.text)
    })

    await expect(reply).resolves.toBe('[flight] • Hi! What would you like to work on?')
    expect(sendToSession).toHaveBeenCalledWith('flight', 'hhi')
    expect(captureSession).toHaveBeenCalledWith('flight', 2000)
  })

  it.each([
    ['keeps the session when tmux does not answer', { cause: new Error('ETIMEDOUT') }, 1],
    ['drops a session that is gone', undefined, 0],
  ])('%s', async (_, options, kept) => {
    vi.mocked(hasTap).mockReturnValueOnce(false)
    vi.mocked(acquireTap).mockRejectedValueOnce(new Error('tmux pipe-pane failed', options))
    const store = createBindingStore(`pty-fallback-tap-${kept}`)
    await store.addSession('chat', { project: 'quant', session: 'flight', boundAt: '2026-08-13T20:39:47.221Z' })
    const reply = await new Promise<string>((resolve) => {
      void createRouter(store).handleMessage({ conversationId: 'chat' }, 'hhi', async (message) => {
        if (message.kind === 'text') resolve(message.text)
      })
    })
    expect(reply).toMatch(kept ? /tmux does not answer/ : /no longer running/)
    expect(await store.listSessions('chat')).toHaveLength(kept)
  })
})

describe('a session that got another name, or whose name has another session', () => {
  const start = '2026-08-13T20:39:47.221Z'
  const say = async (store: ReturnType<typeof createBindingStore>) => new Promise<string>((resolve) => {
    void createRouter(store).handleMessage({ conversationId: 'chat' }, 'hi', async (message) => {
      if (message.kind === 'text') resolve(message.text)
    })
  })

  it('follows a rename', async () => {
    sendToSession.mockClear()
    captureSession.mockResolvedValue('› hi\n\n• Hello\n\n› x')
    const store = createBindingStore('renamed')
    await store.addSession('chat', { project: 'quant', session: 'before', boundAt: start, startedAt: start })
    expect(await say(store)).toMatch(/^\[flight\]/)
    expect(sendToSession).toHaveBeenCalledWith('flight', 'hi')
    expect((await store.getActive('chat'))?.session).toBe('flight')
  })

  it('stays with a conversation that runs again under its name', async () => {
    const store = createBindingStore('resumed')
    await store.addSession('chat', { project: 'quant', session: 'flight', boundAt: start, startedAt: '2026-08-01T00:00:00.000Z', sessionId: 'unresolvable-id' })
    expect(await say(store)).toMatch(/^\[flight\]/)
    expect((await store.getActive('chat'))?.startedAt).toBe(start)
  })

  it('/file and /exit know the new name', async () => {
    await writeFile(join(projectPath, 'note.txt'), 'text of the session')
    for (const command of ['/file -t note.txt', '/exit flight']) {
      const store = createBindingStore(`renamed ${command.slice(1, 5)}`)
      await store.addSession('chat', { project: 'quant', session: 'before', boundAt: start, startedAt: start })
      const replies: string[] = []
      await createRouter(store).handleMessage({ conversationId: 'chat' }, command, async (m) => { if (m.kind === 'text') replies.push(m.text) })
      expect(replies.join()).toContain(command.startsWith('/file') ? 'text of the session' : 'unsubscribed quant/flight')
      expect((await store.getActive('chat'))?.session).toBe(command.startsWith('/file') ? 'flight' : undefined)
    }
  })

  it('sends nothing to another session with the old name', async () => {
    sendToSession.mockClear()
    const store = createBindingStore('replaced')
    await store.addSession('chat', { project: 'quant', session: 'flight', boundAt: start, startedAt: '2026-08-01T00:00:00.000Z' })
    expect(await say(store)).toMatch(/no longer running/)
    expect(sendToSession).not.toHaveBeenCalled()
    expect(await store.listSessions('chat')).toEqual([])
  })
})
