/** The session list and the tmux targets of the app, with the real tmux on a socket of its own. */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const root = vi.hoisted(() => {
  const dir = process.getBuiltinModule('node:fs').mkdtempSync(`${process.env.TMPDIR}/yaco-tmux-sessions-`)
  process.env.YACO_HOME = `${dir}/yaco`
  return dir
})
const { closeShellSession, captureSessionScreen, listShellSessions } = await import('../terminal')
const { acquireTap, releaseTap } = await import('../channels/pty-tap')
const { sendEscape } = await import('../channels/keys')
const { addSSEClient, removeSSEClient } = await import('../notify')
const { sessionRoutes } = await import('../../routes/sessions')

const project = { name: 'p', path: join(root, 'p') }
const tmux = (...args: string[]) => {
  const { status, stdout, stderr } = spawnSync('tmux', args, { encoding: 'utf-8' })
  if (status !== 0) throw new Error(stderr)
  return stdout.trim()
}
const open = (name: string, cwd = project.path, command = 'exec cat') => {
  const pane = tmux('new-session', '-d', '-P', '-F', '#{pane_id}', '-s', name, '-c', cwd, command)
  // Until the new process has changed its folder, tmux gives the one of the server.
  const end = Date.now() + 5000
  while (tmux('-u', 'display-message', '-p', '-t', pane, '#{pane_current_path}') !== cwd) {
    if (Date.now() > end) throw new Error(`${name} does not start in ${cwd}`)
  }
  return pane
}
const names = () => tmux('list-sessions', '-F', '#{session_name}').split('\n')

function write(kind: 'sessions' | 'shell-sessions', name: string, state: object): void {
  mkdirSync(join(root, 'yaco', kind), { recursive: true })
  writeFileSync(join(root, 'yaco', kind, `${name}.json`), JSON.stringify(state))
}
const shell = (name: string) => write('shell-sessions', name, { name, project: 'p', cwd: project.path, createdAt: '2026-01-01T00:00:00.000Z' })
const agent = (handle: string, more: object = {}) =>
  write('sessions', handle, { handle, provider: 'claude', sessionPath: project.path, pid: process.pid, sessionId: 's', status: 'idle', createdAt: '2026-01-01T00:00:00.000Z', ...more })
const row = (name: string, more: object = {}) => ({ name, provider: 'shell', status: 'idle', project: 'p', createdAt: expect.stringMatching(/^\d{4}-.*Z$/) as string, ...more })

beforeEach(() => {
  mkdirSync(join(project.path, 'sub'), { recursive: true })
  tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'keep', '-c', '/', 'sleep 600')
})
afterEach(async () => {
  const server = Number(tmux('display-message', '-p', '#{pid}'))
  spawnSync('tmux', ['-S', join(process.env.TMUX_TMPDIR!, `tmux-${process.getuid!()}`, 'default'), 'kill-server'])
  await vi.waitFor(() => expect(() => process.kill(server, 0)).toThrow()) // The next test must not reach it.
  rmSync(join(root, 'yaco'), { recursive: true, force: true })
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe.skipIf(spawnSync('tmux', ['-V']).status !== 0)('the tmux sessions', () => {
  it('has a row for a session that yaco did not start, in the project of its folder', async () => {
    open('mine', join(project.path, 'sub'))
    expect(await listShellSessions([project])).toEqual([row('mine', { unmanaged: true })])
  })

  it('tells a new session from an ended one with the same name, also in one second', async () => {
    open('mine')
    const [before] = await listShellSessions([project])
    tmux('rename-session', '-t', '=mine', 'renamed')
    open('mine')
    const now = await listShellSessions([project])
    expect(now.find(s => s.name === 'renamed')?.createdAt).toBe(before!.createdAt)
    expect(now.find(s => s.name === 'mine')?.createdAt).not.toBe(before!.createdAt)
  })

  it('has no such row for an agent, a session that said no, one that ends, and one in no project', async () => {
    open('worker')
    agent('worker')
    open('private')
    tmux('set-option', '-t', 'private', '@yaco', 'off')
    open('ending', project.path, `sleep 600 # /x/agent-wrapper.sh`)
    open('elsewhere', '/')
    expect(await listShellSessions([project])).toEqual([])
  })

  it('has a shell of the app once, and as the agent while one runs in it', async () => {
    open('shell-1')
    shell('shell-1')
    expect(await listShellSessions([project])).toEqual([row('shell-1')])
    agent('shell-1', { pane: '%1' })
    expect(await listShellSessions([project])).toEqual([])
    agent('shell-1', { pane: '%1', sessionPath: '/' }) // In no project, so it has no row of its own.
    expect(await listShellSessions([project])).toEqual([row('shell-1')])
  })

  it('has the folder of a session with each character, also in a C locale', async () => {
    const umlaut = { name: 'u', path: join(root, 'projekt-ü') }
    mkdirSync(umlaut.path, { recursive: true })
    open('mine', umlaut.path)
    vi.stubEnv('LC_ALL', 'C')
    try {
      expect(await listShellSessions([umlaut])).toEqual([row('mine', { project: 'u', unmanaged: true })])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('forgets a shell that is gone', async () => {
    shell('shell-1')
    open('shell-10')
    expect(await listShellSessions([project])).toEqual([row('shell-10', { unmanaged: true })])
    expect(existsSync(join(root, 'yaco', 'shell-sessions', 'shell-1.json'))).toBe(false)
  })
})

describe.skipIf(spawnSync('tmux', ['-V']).status !== 0)('the close of a row', () => {
  const close = async (name: string, provider?: string) =>
    (await sessionRoutes.request(`/${name}/close`, { method: 'POST', body: JSON.stringify({ provider }) })).status

  it('ends the complete session for a shell, also one that yaco did not start', async () => {
    open('mine')
    open('shell-1')
    shell('shell-1')
    expect(await close('mine', 'shell')).toBe(200)
    expect(await close('shell-1', 'shell')).toBe(200)
    expect(names()).toEqual(['keep'])
  })

  it('and the start of a shell tell the pages at once', async () => {
    const page = vi.fn()
    addSSEClient(page)
    const start = await sessionRoutes.request('/start', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'shell', cwd: project.path, name: 'shell-1' }),
    })
    expect(start.status).toBe(200)
    expect(page.mock.calls).toEqual([['refresh', 'sessions']])
    expect(await close('shell-1', 'shell')).toBe(200)
    expect(page.mock.calls).toEqual([['refresh', 'sessions'], ['refresh', 'sessions']])
    removeSSEClient(page)
  })

  it('ends nothing when the row is not true any more', async () => {
    open('mine')
    open('shell-1')
    shell('shell-1')
    expect(await close('mine', 'claude')).toBe(409) // Its agent ended.
    expect(await close('shell-1', 'claude')).toBe(409)
    agent('mine', { pane: '%1' })
    expect(await close('mine', 'shell')).toBe(409)
    expect(names()).toEqual(['keep', 'mine', 'shell-1'])
  })
})

describe.skipIf(spawnSync('tmux', ['-V']).status !== 0)('the target of a command', () => {
  it('is never a session with a longer name', async () => {
    const pane = open('foo-2', project.path, 'exec cat -v')
    shell('foo')
    await closeShellSession('foo')
    expect(names()).toContain('foo-2')
    await expect(acquireTap('foo')).rejects.toThrow()
    await sendEscape('foo')
    await sendEscape('foo-2')
    await vi.waitFor(() => expect(tmux('capture-pane', '-p', '-t', pane)).toBe('^['))
  })

  it('is the pane of the agent, not the one on the screen', async () => {
    const pane = open('mine', project.path, 'printf agent; exec cat -v')
    tmux('split-window', '-t', '=mine:', 'printf other; exec cat -v')
    agent('mine', { pane })
    await vi.waitFor(async () => expect(await captureSessionScreen('mine')).toContain('agent'))
    await sendEscape('mine')
    await vi.waitFor(() => expect(tmux('capture-pane', '-p', '-t', pane)).toContain('agent^['))
    await acquireTap('mine')
    expect(tmux('list-panes', '-t', '=mine:', '-F', '#{pane_id} #{pane_pipe}')).toContain(`${pane} 1`)
    await releaseTap('mine')
  })
})
