/** `startAgentSession` returns the session that it started, whatever else starts at the
 *  same time in the same folder. `yaco` is a stub, and tmux is a stub with one session. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const paths = vi.hoisted(() => ({ dir: '' }))
vi.mock('../constants', async (original) => ({
  ...await original<typeof import('../constants')>(),
  get AGENT_SESSIONS_DIR() { return join(paths.dir, 'sessions') },
  get YACO_PATH() { return join(paths.dir, 'yaco') },
}))
vi.mock('../ssh-auth', () => ({ buildChildProcessEnv: () => ({ PATH: `${paths.dir}:${process.env.PATH}` }) }))
vi.mock('../terminal', () => ({ captureSessionScreen: async () => readFileSync(join(paths.dir, 'screen'), 'utf-8') }))

import { openAgentSession, startAgentSession, takesInputNow } from '../agent'

const state = (handle: string) => JSON.stringify({
  handle, provider: 'claude', sessionPath: paths.dir, pid: 1, sessionId: `id-${handle}`, status: 'idle', createdAt: new Date().toISOString(),
})
const script = (name: string, body: string) => {
  writeFileSync(join(paths.dir, name), `#!/bin/bash\n${body}\n`)
  chmodSync(join(paths.dir, name), 0o755)
}
const argv = () => readFileSync(join(paths.dir, 'argv'), 'utf-8').trim().split('\n')

beforeAll(() => { paths.dir = mkdtempSync(join(tmpdir(), 'yaco-agent-start-')) })
afterAll(() => rmSync(paths.dir, { recursive: true, force: true }))
beforeEach(() => {
  rmSync(join(paths.dir, 'sessions'), { recursive: true, force: true })
  rmSync(join(paths.dir, 'argv'), { force: true })
  mkdirSync(join(paths.dir, 'sessions'))
  script('tmux', '[ "$*" = "has-session -t =shell-x" ]')
  // Another session gets its state file first, then this one.
  script('yaco', `echo "$*" >> '${paths.dir}/argv'
id=
while [ "$1" != -n ]; do [ "$1" != --resume ] || id="$2"; shift; done
echo '${state('OTHER')}' > '${paths.dir}'/sessions/$2-other.json
sleep 0.5
echo '${state('OWN')}' | sed "s/id-OWN/\${id:-id-$2}/; s/OWN/$2/g" > '${paths.dir}'/sessions/$2.json`)
})

describe('startAgentSession', () => {
  it('returns its own session without a name, also when another one is there first', async () => {
    const { handle } = await startAgentSession('claude', undefined, paths.dir, 'look')
    expect(handle).toMatch(/^claude-[a-z]+-[a-z]+-[a-z]+-[0-9a-f]{6}$/)
    expect(argv()).toEqual([`agent start claude --json look -n ${handle}`])
  })

  it('gives two starts with one name a session each', async () => {
    const started = await Promise.all([1, 2].map(() => startAgentSession('claude', 'triage', paths.dir, 'look')))
    expect(started.map((s) => s.handle)).toEqual(['triage', 'triage-2'])
    expect(started.map((s) => s.sessionId)).toEqual(['id-triage', 'id-triage-2'])
  })

  it('does not take the name of an older session or of a tmux session', async () => {
    writeFileSync(join(paths.dir, 'sessions', 'triage.json'), state('triage'))
    expect((await startAgentSession('claude', 'triage', paths.dir, 'look')).handle).toBe('triage-2')
    expect((await startAgentSession('claude', 'shell-x', paths.dir)).handle).toBe('shell-x-2')
  })

  it('does not take a session with another id for the one that it resumes', async () => {
    script('yaco', `echo '${state('back')}' > '${paths.dir}'/sessions/back.json
sleep 0.5
echo '${state('back')}' | sed 's/id-back/sid/' > '${paths.dir}'/sessions/back.json`)
    expect(await startAgentSession('claude', 'back', paths.dir, undefined, 'sid')).toEqual({ handle: 'back', sessionId: 'sid' })
  })

  it('resumes under the name, or under a new one', async () => {
    expect((await startAgentSession('claude', 'back', paths.dir, undefined, 'id-back')).handle).toBe('back')
    const { handle } = await startAgentSession('codex', undefined, paths.dir, undefined, 'sid')
    expect(argv()).toEqual(['agent start claude --json --resume id-back -n back', `agent start codex --json --resume sid -n ${handle}`])
  })

  it('says at once that the folder is gone', async () => {
    const gone = join(paths.dir, 'gone')
    await expect(startAgentSession('claude', 'x', gone)).rejects.toThrow(`the folder does not exist: ${gone}`)
  })

  it('says at once that the CLI cannot start', async () => {
    rmSync(join(paths.dir, 'yaco'))
    await expect(startAgentSession('claude', 'x', paths.dir)).rejects.toThrow('ENOENT')
  })

  it('opens the session when tmux has it, before the provider runs', async () => {
    const pane = join(paths.dir, 'pane'), go = join(paths.dir, 'go')
    script('tmux', `[ "$*" = "show-options -v -t =back: mouse" ] && [ -f '${pane}' ] && echo on`)
    script('yaco', `echo '${state('back')}' | sed 's/"pid":1/"pid":0/' > '${paths.dir}'/sessions/back.json
touch '${pane}'
while [ ! -f '${go}' ]; do sleep 0.02; done
echo "bad flag" >&2; exit 1`)
    const { handle, started } = await openAgentSession('claude', 'back', paths.dir)
    expect(handle).toBe('back')
    const result = started.catch(String)
    writeFileSync(go, '')
    expect(await result).toContain('bad flag')
  })

  it('a start whose CLI ends well is no failure, also with no PID', async () => {
    script('tmux', '[ "$1" = show-options ] && echo on')
    script('yaco', `echo '${state('slow')}' | sed 's/"pid":1/"pid":0/' > '${paths.dir}'/sessions/slow.json; sleep 0.3`)
    const { started } = await openAgentSession('claude', 'slow', paths.dir)
    expect(await started).toEqual({ handle: 'slow', sessionId: 'id-slow' })
  }, 3_000)

  it('follows a rename of the session before its provider runs', async () => {
    const sessions = join(paths.dir, 'sessions'), go = join(paths.dir, 'go-rename')
    const waiting = state('first').replace('"pid":1', '"pid":0')
    script('tmux', '[ "$1" = show-options ] && echo on')
    script('yaco', `echo '${waiting}' > '${sessions}/first.json'
while [ ! -f '${go}' ]; do sleep 0.02; done
echo '${waiting}' | sed 's/"handle":"first"/"handle":"second"/' > '${sessions}/second.json'
echo second > '${sessions}/.renamed-first'
rm '${sessions}/first.json'
sleep 0.3
sed 's/"pid":0/"pid":7/' '${sessions}/second.json' > '${sessions}/second.part'
mv '${sessions}/second.part' '${sessions}/second.json'
sleep 5`)
    const { handle, started } = await openAgentSession('claude', 'first', paths.dir)
    expect(handle).toBe('first')
    writeFileSync(go, '')
    expect(await started).toEqual({ handle: 'second', sessionId: 'id-first' })
  }, 4_000)

  describe('takes input', () => {
    const rule = '─'.repeat(40)
    const trust = `${rule}\n Trust this folder?\n\n ❯ No, exit\n   Yes, I trust this folder\n`
    const screen = (text: string) => writeFileSync(join(paths.dir, 'screen'), text)
    const open = async (row = state('new')) => {
      script('yaco', `echo '${row}' > '${paths.dir}'/sessions/new.json`)
      const { started, takesInput } = await openAgentSession('claude', 'new', paths.dir)
      await started
      return takesInput
    }

    it('when the input box is there, not at the dialog before it', async () => {
      screen(trust)
      const takesInput = await open()
      let answer: boolean | undefined
      const answered = takesInput().then(value => { answer = value })
      await new Promise(resolve => setTimeout(resolve, 300))
      expect(answer).toBeUndefined()
      screen(`${rule}\n❯ \n${rule}\n  status\n`)
      await answered
      expect(answer).toBe(true)
    })

    it('never, when a dialog waits for the user', async () => {
      screen(trust)
      const takesInput = await open(state('new').replace('"idle"', '"blocked"'))
      expect(await takesInput()).toBe(false)
    }, 2_000)

    it('not for another session that took the name', async () => {
      screen(trust)
      const takesInput = await open()
      writeFileSync(join(paths.dir, 'sessions', 'new.json'), state('new').replace(/"createdAt":"[^"]*"/, '"createdAt":"later"').replace('"idle"', '"blocked"'))
      screen(`${rule}\n❯ \n${rule}\n  status\n`)
      expect(await Promise.race([takesInput(), new Promise(resolve => setTimeout(resolve, 500, 'waits'))])).toBe('waits')
    })

    it('is known for a session that already runs', async () => {
      writeFileSync(join(paths.dir, 'sessions', 'old.json'), state('old'))
      screen(trust)
      expect(await takesInputNow('old')).toBe(false)
      screen(`${rule}\n❯ \n${rule}\n  status\n`)
      expect(await takesInputNow('old')).toBe(true)
      expect(await takesInputNow('gone')).toBe(false)
    })
  })

  it('gives the error of the CLI, and the name is free again', async () => {
    script('yaco', 'echo broken >&2; exit 1')
    await expect(startAgentSession('claude', 'triage', paths.dir)).rejects.toThrow('broken')
    script('yaco', `echo '${state('triage')}' > '${paths.dir}'/sessions/triage.json`)
    expect((await startAgentSession('claude', 'triage', paths.dir)).handle).toBe('triage')
  })
})
