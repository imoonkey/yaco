import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  stripAnsi,
  acquireTap,
  releaseTap,
  recordOffset,
  sliceFromOffset,
  waitForQuiet,
  hasTap,
  shutdownAllTaps,
  sweepStaleTaps,
} from '../channels/pty-tap'

describe('stripAnsi', () => {
  it('removes CSI sequences', () => {
    expect(stripAnsi('hello\x1b[31mworld\x1b[0m')).toBe('helloworld')
  })

  it('removes OSC sequences with BEL terminator', () => {
    expect(stripAnsi('\x1b]0;title\x07after')).toBe('after')
  })

  it('removes OSC sequences with ST terminator', () => {
    expect(stripAnsi('\x1b]0;title\x1b\\after')).toBe('after')
  })

  it('removes charset designators', () => {
    expect(stripAnsi('\x1b(Bhello')).toBe('hello')
  })

  it('removes other C0 controls but keeps \\n and \\t', () => {
    expect(stripAnsi('a\nb\tc\x07d')).toBe('a\nb\tc d'.replace(' d', 'd'))
  })

  it('passes through plain text', () => {
    expect(stripAnsi('plain text 123')).toBe('plain text 123')
  })
})

const tmuxAvailable = (() => {
  try {
    const r = spawnSync('tmux', ['-V'])
    return r.status === 0
  } catch { return false }
})()

const testIfTmux = tmuxAvailable ? it : it.skip

describe('pty-tap (real tmux)', () => {
  let sessionName = ''
  // `sweepStaleTaps` stops each tap in the temp folder, also one of another process.
  const taps = mkdtempSync(join(tmpdir(), 'yaco-taps-'))

  const keep = `wf-tap-keep-${process.pid}` // Else a tmux server can end with the last session of a test.

  beforeAll(() => { spawnSync('tmux', ['new-session', '-d', '-s', keep, 'sleep 600']) })

  beforeEach(async () => {
    vi.stubEnv('TMPDIR', taps)
    await shutdownAllTaps()
    sessionName = `wf-tap-test-${process.pid}-${Date.now()}`
    spawnSync('tmux', ['kill-session', '-t', sessionName], { stdio: 'ignore' })
  })

  afterAll(async () => {
    await shutdownAllTaps()
    for (const name of [sessionName, keep]) spawnSync('tmux', ['kill-session', '-t', name], { stdio: 'ignore' })
    vi.unstubAllEnvs()
    rmSync(taps, { recursive: true, force: true })
  })

  testIfTmux('captures pane output through tap', async () => {
    spawnSync('tmux', ['new-session', '-d', '-s', sessionName, '-x', '80', '-y', '24',
      'sleep 0.3; for i in 1 2 3 4 5; do echo line $i; sleep 0.2; done; sleep 5'])

    await acquireTap(sessionName)
    expect(hasTap(sessionName)).toBe(true)

    // Poll until the script's full burst has flowed through the tap, rather
    // than racing a fixed sleep against the subprocess's 0.2s line cadence
    // (the fixed wait was flaky under load). Bounded well within the 10s budget.
    const deadline = Date.now() + 8000
    let slice = sliceFromOffset(sessionName, 0)
    while (!/line 5/.test(slice.text) && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 100))
      slice = sliceFromOffset(sessionName, 0)
    }

    const offset = recordOffset(sessionName)
    expect(offset).toBeGreaterThan(0)
    expect(slice.text).toMatch(/line 5/)
    expect(slice.truncated).toBe(false)

    await releaseTap(sessionName)
    expect(hasTap(sessionName)).toBe(false)

    spawnSync('tmux', ['kill-session', '-t', sessionName], { stdio: 'ignore' })
  }, 10_000)

  testIfTmux('refCounts when acquired twice', async () => {
    spawnSync('tmux', ['new-session', '-d', '-s', sessionName, '-x', '80', '-y', '24', 'sleep 30'])

    await acquireTap(sessionName)
    await acquireTap(sessionName)
    expect(hasTap(sessionName)).toBe(true)

    await releaseTap(sessionName)
    // Still held by second reference
    expect(hasTap(sessionName)).toBe(true)

    await releaseTap(sessionName)
    expect(hasTap(sessionName)).toBe(false)

    spawnSync('tmux', ['kill-session', '-t', sessionName], { stdio: 'ignore' })
  }, 10_000)

  testIfTmux('waitForQuiet returns when buffer stops growing', async () => {
    spawnSync('tmux', ['new-session', '-d', '-s', sessionName, '-x', '80', '-y', '24',
      'echo burst1; echo burst2; sleep 30'])

    await acquireTap(sessionName)
    const result = await waitForQuiet(sessionName, { quietMs: 500, timeoutMs: 3000, pollMs: 100 })
    expect(result.quiet).toBe(true)

    await releaseTap(sessionName)
    spawnSync('tmux', ['kill-session', '-t', sessionName], { stdio: 'ignore' })
  }, 8_000)

  testIfTmux('taps a new session with the name of one that ended', async () => {
    const open = (command: string) => spawnSync('tmux', ['new-session', '-d', '-s', sessionName, command])
    open('sleep 0.3; echo first')
    await acquireTap(sessionName)
    await vi.waitFor(() => expect(hasTap(sessionName)).toBe(false), { timeout: 4000 })
    expect(sliceFromOffset(sessionName, 0).text).toContain('first')

    open('sleep 0.5; echo second; sleep 5')
    await acquireTap(sessionName)
    await vi.waitFor(() => expect(sliceFromOffset(sessionName, 0).text).toContain('second'), { timeout: 4000 })
    expect(sliceFromOffset(sessionName, 0).text).not.toContain('first')
    await releaseTap(sessionName)
    spawnSync('tmux', ['kill-session', '-t', sessionName], { stdio: 'ignore' })
  }, 12_000)

  testIfTmux('sweepStaleTaps leaves a tap that is in use', async () => {
    spawnSync('tmux', ['new-session', '-d', '-s', sessionName, 'sleep 0.5; echo after; sleep 5'])
    await acquireTap(sessionName)
    sweepStaleTaps()
    await vi.waitFor(() => expect(sliceFromOffset(sessionName, 0).text).toContain('after'), { timeout: 4000 })
    await releaseTap(sessionName)
    spawnSync('tmux', ['kill-session', '-t', sessionName], { stdio: 'ignore' })
  }, 8_000)

  testIfTmux('acquire fails for nonexistent tmux session', async () => {
    await expect(acquireTap('definitely-not-a-real-session-xyz')).rejects.toThrow()
  })

  testIfTmux('sweepStaleTaps unlinks orphan fifos', async () => {
    const orphan = join(tmpdir(), `wf-wechat-tap-orphan-${process.pid}.fifo`)
    spawnSync('mkfifo', [orphan])
    sweepStaleTaps()
    expect(existsSync(orphan)).toBe(false)
  })
})
