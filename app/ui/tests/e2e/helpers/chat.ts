import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serverHome } from './cleanup'
import { RECORDS, toLines, type Provider } from './providerLog.mjs'
import type { PromptQuestion } from '../../../src/types'
import { LIVE_TEXT_COMMAND } from '../../../../../cli/src/lib/core/agent/live-text.ts'
import { FakeDialog } from '../../../../../cli/test/helpers/fake-dialog.ts'
import { requireEphemeralHome, runTag, seedSession, type FixtureProject, type SeedSessionOpts } from './workspace'

export type { Provider } from './providerLog.mjs'

const CLI = fileURLToPath(new URL('../../../../../cli/bin/yaco.mjs', import.meta.url))
const FAKE_AGENT = fileURLToPath(new URL('./fakeAgent.mjs', import.meta.url))

type EventName = keyof (typeof RECORDS)['claude']

/** A live agent session as the server sees one: a state file, a provider log, and a
 *  tmux session with a process that takes input. */
export class FakeSession {
  readonly name: string
  readonly provider: Provider
  private log: string
  private readonly logs: string[] = []
  private sessionId: string
  private readonly path: string
  private n = 0

  constructor(project: FixtureProject, provider: Provider) {
    requireEphemeralHome() // Before the first write: a real home gets no fixture logs.
    this.name = `${provider}-${runTag()}`
    this.provider = provider
    this.path = project.path
    this.sessionId = `seed-${this.name}`
    this.log = this.newLog()
    this.setStatus('idle')
    execFileSync('tmux', ['new-session', '-d', '-s', this.name, '-x', '100', '-y', '30', process.execPath, FAKE_AGENT, provider, this.log])
  }

  private newLog(): string {
    const log = this.provider === 'claude'
      ? join(serverHome(), '.claude', 'projects', this.path.replace(/[^a-zA-Z0-9-]/g, '-'), `${this.sessionId}.jsonl`)
      : join(serverHome(), '.codex', 'sessions', '2026', '12', '23', `rollout-2026-12-23T09-00-00-${this.sessionId}.jsonl`)
    mkdirSync(dirname(log), { recursive: true })
    writeFileSync(log, '')
    this.logs.push(log)
    return log
  }

  /** What a `/clear` does: the session goes on in a new log. */
  clear(): void {
    this.sessionId = `${this.sessionId}-next`
    this.log = this.newLog()
    this.setStatus('idle')
  }

  /** The tmux clients that show this session. */
  clients(): number {
    return execFileSync('tmux', ['list-clients', '-t', `=${this.name}`], { encoding: 'utf-8' }).split('\n').filter(Boolean).length
  }

  /** Columns and rows of its tmux window. */
  windowSize(): string {
    return execFileSync('tmux', ['display-message', '-p', '-t', `=${this.name}:`, '#{window_width}x#{window_height}'], { encoding: 'utf-8' }).trim()
  }

  /** How many inotify watches of the server are on its log. Linux only. */
  watches(): number {
    const mark = ` ino:${statSync(this.log).ino.toString(16)} `
    const read = (path: string): string => { try { return readFileSync(path, 'utf-8') } catch { return '' } } // It ended.
    const list = (path: string): string[] => { try { return readdirSync(path) } catch { return [] } }
    return readdirSync('/proc')
      .filter(pid => /^\d+$/.test(pid) && read(`/proc/${pid}/cmdline`).includes('server/src/index.ts'))
      .flatMap(pid => list(`/proc/${pid}/fdinfo`).flatMap(fd => read(`/proc/${pid}/fdinfo/${fd}`).split('\n')))
      .filter(line => line.startsWith('inotify ') && line.includes(mark)).length
  }

  setStatus(status: SeedSessionOpts['status'], extra: Partial<SeedSessionOpts> = {}): void {
    seedSession({
      handle: this.name, provider: this.provider, sessionPath: this.path,
      sessionId: this.sessionId, status, statusEnteredAt: new Date().toISOString(), ...extra,
    })
  }

  /** Open a question in the terminal, with the hooks that an agent sends before and after
   *  it. Without `reports` the one after it is lost. */
  ask(questions: PromptQuestion[], { reports = true } = {}): void {
    this.setStatus('processing')
    const tool = this.provider === 'claude' ? 'AskUserQuestion' : 'request_user_input'
    const home = requireEphemeralHome()
    const args = (event: string) => [CLI, 'agent', 'hook-event', event]
    const payload = {
      session_id: this.sessionId, tool_name: tool, tool_input: new FakeDialog(this.provider, questions).input, tool_use_id: `call-${this.n++}`,
    }
    execFileSync(process.execPath, args('PreToolUse'), { env: { ...process.env, YACO_HOME: home }, input: JSON.stringify(payload) })
    const hook = reports ? { args: args('PostToolUse'), home, payload } : null
    this.press('-l', `ask:${JSON.stringify({ questions, hook })}`)
    this.press('Enter')
  }

  /** Press keys in the terminal, as a user there does. */
  press(...keys: string[]): void {
    execFileSync('tmux', ['send-keys', '-t', `=${this.name}:`, ...keys])
  }

  /** Append one event to the log, as the agent would. */
  write<E extends EventName>(event: E, ...args: Parameters<(typeof RECORDS)['claude'][E]> extends [number, ...infer Rest] ? Rest : never): void {
    const make = RECORDS[this.provider][event] as (n: number, ...rest: unknown[]) => object[]
    appendFileSync(this.log, toLines(make(this.n++, ...args)))
  }

  /** Where the hook of Claude writes the text of a reply, if a reader made the file. */
  get liveText(): string {
    return join(requireEphemeralHome(), 'live-text', `${this.sessionId}.jsonl`)
  }

  /** A reply that is written piece by piece. Each `piece` is a run of the hook that `yaco
   *  install` sets; `log` is its record, with the time of now. */
  reply(turn: string): { piece: (delta: string, final?: boolean) => void; log: () => void } {
    const id = `message-${this.n++}`
    let index = 0
    let text = ''
    return {
      piece: (delta, final = false) => {
        text += delta
        execFileSync('sh', ['-c', LIVE_TEXT_COMMAND], {
          input: JSON.stringify({ session_id: this.sessionId, prompt_id: turn, hook_event_name: 'MessageDisplay', message_id: id, index: index++, final, delta }),
          env: { ...process.env, YACO_HOME: requireEphemeralHome(), CLAUDE_CODE_SESSION_ID: this.sessionId },
        })
      },
      log: () => {
        const records = RECORDS[this.provider].assistant(this.n++, text.trim()).map(record => ({ ...record, timestamp: new Date().toISOString() }))
        appendFileSync(this.log, toLines(records))
      },
    }
  }

  /** Run a hook of the agent, as its provider does: the command that `yaco install` sets
   *  gets the payload on stdin. */
  hook(event: string, turn: string, payload: object = {}): void {
    execFileSync(process.execPath, [CLI, 'agent', 'hook-event', event], {
      input: JSON.stringify({ session_id: this.sessionId, hook_event_name: event, [this.provider === 'claude' ? 'prompt_id' : 'turn_id']: turn, ...payload }),
      env: { ...process.env, YACO_HOME: requireEphemeralHome() },
    })
  }

  /** A command that runs, in the log and in the hooks. It returns what ends it. */
  run(turn: string, command: string): { payload: object; end: () => void } {
    const n = this.n++
    const payload = { tool_name: 'Bash', tool_use_id: `${this.provider === 'claude' ? 'toolu' : 'item'}_${n}`, tool_input: { command } }
    appendFileSync(this.log, toLines(RECORDS[this.provider].running(n, command)))
    this.hook('PreToolUse', turn, payload)
    return {
      payload,
      end: () => {
        appendFileSync(this.log, toLines(RECORDS[this.provider].run(n, command, 'done').slice(this.provider === 'claude' ? 1 : 0)))
        this.hook('PostToolUse', turn, payload)
      },
    }
  }

  dispose(): void {
    execFileSync('tmux', ['kill-session', '-t', `=${this.name}`])
    rmSync(join(requireEphemeralHome(), 'sessions', `${this.name}.json`), { force: true })
    rmSync(join(requireEphemeralHome(), 'running', this.name), { recursive: true, force: true })
    rmSync(join(requireEphemeralHome(), 'prompts', this.name), { recursive: true, force: true })
    for (const log of this.logs) rmSync(log, { force: true })
  }
}
