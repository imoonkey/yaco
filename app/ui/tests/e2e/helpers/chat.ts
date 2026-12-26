import { expect, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serverHome } from './cleanup'
import { RECORDS, toLines, type Provider } from './providerLog.mjs'
import type { PromptPermission, PromptQuestion } from '../../../src/types'
import { LIVE_TEXT_COMMAND } from '../../../../../cli/src/lib/core/agent/live-text.ts'
import { FakeDialog } from '../../../../../cli/test/helpers/fake-dialog.ts'
import { FakePlan } from '../../../../../cli/test/helpers/fake-plan.ts'
import { FakePermission } from '../../../../../cli/test/helpers/fake-permission.ts'
import {
  activityPanel, requireEphemeralHome, runTag, sectionHeader, seedSession, selectProject, waitForAppReady, type FixtureProject, type SeedSessionOpts,
} from './workspace'

export type { Provider } from './providerLog.mjs'

const CLI = fileURLToPath(new URL('../../../../../cli/bin/yaco.mjs', import.meta.url))
const FAKE_AGENT = fileURLToPath(new URL('./fakeAgent.mjs', import.meta.url))

type EventName = keyof (typeof RECORDS)['claude']

/** A live agent session as the server sees one: a state file, a provider log, and a
 *  tmux session with a process that takes input. */
export class FakeSession {
  name: string
  readonly provider: Provider
  private log: string
  private readonly logs: string[] = []
  private sessionId: string
  private readonly path: string
  private readonly createdAt = new Date().toISOString()
  private n = 0
  private ended = false
  /** Where the agent works, in the records from now on. If unset they are of an old process. */
  cwd: string | null = null
  /** What the next record of a Claude log follows, when that is not the last one. */
  private parent: number | null = null

  constructor(project: FixtureProject, provider: Provider, name = `${provider}-${runTag()}`) {
    requireEphemeralHome() // Before the first write: a real home gets no fixture logs.
    this.name = name
    this.provider = provider
    this.path = project.path
    this.sessionId = provider === 'claude' ? randomUUID() : `seed-${this.name}`
    this.log = this.newLog()
    // Before the state: a reconcile deletes the state of a session that is not in tmux.
    execFileSync('tmux', ['new-session', '-d', '-s', this.name, '-x', '100', '-y', '30', process.execPath, FAKE_AGENT, provider, this.log])
    this.setStatus('idle')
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

  /** Claude makes the new log only after the hook of the first prompt there, with a copy of
   *  the last `kept` records. The fake agent does the same; `begin` is for a prompt of the spec. */
  moveToDaemon(kept: number): { begin: () => void } {
    const old = { log: this.log, sessionId: this.sessionId }
    this.sessionId = randomUUID()
    this.log = join(dirname(old.log), `${this.sessionId}.jsonl`)
    const head = readFileSync(old.log, 'utf-8').split('\n').filter(Boolean).slice(-kept).map(line => `${line}\n`).join('')
    const pid = Number(execFileSync('tmux', ['display-message', '-p', '-t', `=${this.name}:`, '#{pane_pid}'], { encoding: 'utf-8' }))
    const job = this.sessionId.slice(0, 8)
    const claude = join(serverHome(), '.claude')
    const write = (path: string, value: object) => {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, JSON.stringify(value))
      this.logs.push(path)
    }
    write(join(claude, 'jobs', job, 'state.json'), { sessionId: this.sessionId, resumeSessionId: this.sessionId, createdAt: new Date().toISOString() })
    write(join(claude, 'sessions', `${pid}.json`), { pid, sessionId: old.sessionId, kind: 'interactive', parkedJobId: job })
    const { args, payload } = this.hookCall('UserPromptSubmit', { hook_event_name: 'UserPromptSubmit', transcript_path: this.log, prompt_id: 'A', prompt: 'x' })
    write(`${old.log}.moved`, { path: this.log, head, hook: { args, payload, env: { YACO_HOME: requireEphemeralHome(), HOME: serverHome() } } })
    this.logs.push(this.log)
    const state = join(requireEphemeralHome(), 'sessions', `${this.name}.json`)
    writeFileSync(state, JSON.stringify({ ...JSON.parse(readFileSync(state, 'utf-8')), pid }))
    appendFileSync(old.log, toLines([{ type: 'continued-in', timestamp: new Date().toISOString(), sessionId: old.sessionId, continuedInSessionId: this.sessionId }]))
    return { begin: () => writeFileSync(this.log, head) }
  }

  hasLog(): boolean { return existsSync(this.log) }

  /** What `yaco agent rename` does: the same session has another name. */
  rename(name: string): void {
    execFileSync(process.execPath, [CLI, 'agent', 'rename', this.name, name], { env: { ...process.env, YACO_HOME: requireEphemeralHome() } })
    this.name = name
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
      sessionId: this.sessionId, status, statusEnteredAt: new Date().toISOString(), createdAt: this.createdAt, ...extra,
    })
  }

  /** Open a question in the terminal, with the hooks that an agent sends before and after
   *  it. Without `reports` the one after it is lost. */
  ask(questions: PromptQuestion[], { reports = true } = {}): void {
    this.setStatus('processing')
    const tool = this.provider === 'claude' ? 'AskUserQuestion' : 'request_user_input'
    const payload = { tool_name: tool, tool_input: new FakeDialog(this.provider, questions).input, tool_use_id: `call-${this.n++}` }
    this.fire('PreToolUse', payload)
    this.press('-l', `ask:${JSON.stringify({ questions, hook: reports ? this.hookCall('PostToolUse', payload) : null })}`)
    this.press('Enter')
  }

  /** What the log of Claude has of a dialog that is over. */
  answered(questions: PromptQuestion[], answers: Record<string, string>): void {
    appendFileSync(this.log, toLines((RECORDS.claude as unknown as { answered: (n: number, ...rest: unknown[]) => object[] }).answered(this.n++, questions, answers)))
  }

  /** Codex asks and goes on with its work: a hook and a record, but no dialog. */
  askAside(turn: string, questions: { title: string; options: string[] | null }[]): void {
    const payload = { tool_name: 'request_user_input_async', tool_input: { questions }, tool_use_id: `call-${this.n}` }
    this.hook('PreToolUse', turn, payload)
    appendFileSync(this.log, toLines(RECORDS.codex.askAside(this.n++, questions)))
    this.hook('PostToolUse', turn, payload)
  }

  /** What `yaco agent ask` files: a row in the bell, while the agent goes on. */
  fileAsk(question: string, options: string[]): void {
    const path = join(requireEphemeralHome(), 'asks', `${this.sessionId}.ask.json`)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify({ sessionId: this.sessionId, id: 'ask', at: new Date().toISOString(), question, options: options.map(label => ({ label })), otherwise: 'nothing changes' }))
    this.logs.push(path)
  }

  screen(): string {
    return execFileSync('tmux', ['capture-pane', '-p', '-t', `=${this.name}:`], { encoding: 'utf-8' })
  }

  /** Open a permission dialog in the terminal, with the hooks before and after it. One that
   *  `replaces` another comes while the session is still blocked on that. */
  request(permission: PromptPermission, { replaces = false, agent }: { replaces?: boolean; agent?: { id: string; type: string } } = {}): void {
    if (!replaces) this.setStatus('processing')
    const { tool, input } = (permission.kind === 'plan' ? new FakePlan(permission.plan) : new FakePermission(this.provider, permission)).call
    const payload = { tool_name: tool, tool_input: input, tool_use_id: `call-${this.n++}`, cwd: this.path, ...(agent && { agent_id: agent.id, agent_type: agent.type }) }
    this.fire('PreToolUse', payload)
    this.fire('PermissionRequest', { ...payload, tool_use_id: undefined })
    this.press('-l', `request:${JSON.stringify({ permission, agentType: agent?.type, hook: this.hookCall('PostToolUse', payload) })}`)
    this.press('Enter')
  }

  /** A turn of Codex that ends with a plan: its record, its Stop hook, and then the menu. */
  planMenu(plan: string): void {
    this.setStatus('processing')
    appendFileSync(this.log, toLines(RECORDS.codex.plan(this.n++, 'turn-plan', plan)))
    this.hook('Stop', 'turn-plan', { cwd: this.path })
    const next = { hook_event_name: 'UserPromptSubmit', turn_id: 'turn-next', prompt: 'Implement the plan.' }
    this.press('-l', `plan-menu:${JSON.stringify({ plan, hook: this.hookCall('UserPromptSubmit', next) })}`)
    this.press('Enter')
  }

  private hookCall(event: string, payload: object) {
    return { args: [CLI, 'agent', 'hook-event', event], home: requireEphemeralHome(), payload: { session_id: this.sessionId, ...payload } }
  }

  private fire(event: string, payload: object): void {
    const { args, home, payload: input } = this.hookCall(event, payload)
    execFileSync(process.execPath, args, { env: { ...process.env, YACO_HOME: home, HOME: serverHome() }, input: JSON.stringify(input) })
  }

  /** Press keys in the terminal, as a user there does. */
  press(...keys: string[]): void {
    execFileSync('tmux', ['send-keys', '-t', `=${this.name}:`, ...keys])
  }

  /** The number of the last event. */
  get last(): number { return this.n - 1 }

  /** A rewind of Claude: the next event follows event `n`, and all since then is left. */
  rewindTo(n: number): void { this.parent = n }

  /** Append one event to the log, as the agent would. */
  write<E extends EventName>(event: E, ...args: Parameters<(typeof RECORDS)['claude'][E]> extends [number, ...infer Rest] ? Rest : never): void {
    const make = RECORDS[this.provider][event] as (n: number, ...rest: unknown[]) => object[]
    const records = make(this.n++, ...args)
    if (this.parent !== null) records[0] = { ...records[0], parentUuid: `uuid-${this.parent}` }
    this.parent = null
    const lines = this.cwd === null
      ? toLines(records)
      : toLines(records.map(record => ({ ...record, timestamp: new Date().toISOString() }))).replaceAll('"cwd":"/repo"', `"cwd":${JSON.stringify(this.cwd)}`)
    appendFileSync(this.log, lines)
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
        // `cat` takes the input also when the hook ends without a read of it.
        execFileSync('sh', ['-c', `cat | { ${LIVE_TEXT_COMMAND}; }`], {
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
    this.fire(event, { hook_event_name: event, transcript_path: this.log, [this.provider === 'claude' ? 'prompt_id' : 'turn_id']: turn, ...payload })
  }

  /** Claude starts a shell in the background, or tells that it ended. */
  shell(turn: string, id: string): void {
    this.hook('PostToolUse', turn, { tool_name: 'Bash', tool_response: { stdout: '', backgroundTaskId: id } })
  }
  /** Its turn ends, and these run in the background. */
  stopWith(turn: string, ...types: ('shell' | 'monitor' | 'subagent')[]): void {
    this.hook('Stop', turn, { background_tasks: types.map((type, n) => ({ id: `task-${n}`, type, status: 'running' })) })
  }
  shellEnds(id: string): void {
    const content = `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n<summary>It ended</summary>\n</task-notification>`
    appendFileSync(this.log, toLines([{ type: 'queue-operation', operation: 'enqueue', timestamp: new Date().toISOString(), sessionId: this.sessionId, content }]))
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

  /** Start a subagent with a log of its own. `write` adds to that log (records from number 2 on), `end` tells the log of
   *  the session that it ended. */
  subagent(name: string, { failed = false } = {}): { id: string; write: (records: object[]) => void; end: () => void } {
    const start = this.n++
    const id = `${this.provider === 'claude' ? 'a' : 'thread-'}${start}${runTag().replace(/[^a-z0-9]/gi, '')}`
    const now = (records: object[]) => toLines(records.map(record => ({ ...record, timestamp: new Date().toISOString() })))
    let log: string
    if (this.provider === 'claude') {
      const folder = join(this.log.slice(0, -'.jsonl'.length), 'subagents')
      mkdirSync(folder, { recursive: true })
      if (!this.logs.includes(folder)) this.logs.push(folder)
      writeFileSync(join(folder, `agent-${id}.meta.json`), JSON.stringify({ agentType: 'Explore', description: name, toolUseId: `toolu_${start}` }))
      log = join(folder, `agent-${id}.jsonl`)
      writeFileSync(log, now(RECORDS.claude.user(0, `Do ${name}`).map(record => ({ ...record, isSidechain: true }))))
    } else {
      log = join(dirname(this.log), `rollout-2026-12-23T09-00-01-${id}.jsonl`)
      this.logs.push(log)
      const source = { subagent: { thread_spawn: { parent_thread_id: this.sessionId, depth: 1, agent_path: `/root/${name}`, agent_role: null } } }
      const payload = { id, session_id: this.sessionId, parent_thread_id: this.sessionId, subagent_history_start_ordinal: 2, source }
      writeFileSync(log, now([{ ordinal: 0, type: 'session_meta', payload }, ...RECORDS.codex.assistant(1, 'A copy of the parent')]))
    }
    appendFileSync(this.log, now(RECORDS[this.provider].subagentStart(start, { id, name })))
    return {
      id,
      write: records => appendFileSync(log, now(records.map(record => (this.provider === 'claude' ? { ...record, isSidechain: true } : record)))),
      end: () => appendFileSync(this.log, now(RECORDS[this.provider].subagentEnd(this.n++, { id, name, start, failed }))),
    }
  }

  /** As an `/exit`: the log stays. */
  end(): void {
    if (this.ended) return
    this.ended = true
    execFileSync('tmux', ['kill-session', '-t', `=${this.name}`])
    rmSync(join(requireEphemeralHome(), 'sessions', `${this.name}.json`), { force: true })
    rmSync(join(requireEphemeralHome(), 'running', this.name), { recursive: true, force: true })
    rmSync(join(requireEphemeralHome(), 'prompts', this.name), { recursive: true, force: true })
  }

  dispose(): void {
    this.end()
    for (const log of this.logs) rmSync(log, { recursive: true, force: true })
  }
}

export const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 } },
} as const
export type Device = keyof typeof DEVICES

export async function openChat(page: Page, project: FixtureProject, session: FakeSession, device: Device): Promise<void> {
  await page.goto('/')
  await waitForAppReady(page)
  await selectProject(page, project.name)
  await expect(sectionHeader(page, 'Sessions')).toBeVisible()
  await (device === 'phone' ? page : activityPanel(page)).getByText(session.name, { exact: true }).first().click()
  if (device === 'desktop') await page.getByRole('button', { name: 'Show chat', exact: true }).click()
  await expect(page.getByTestId('chat-view')).toBeVisible()
}
