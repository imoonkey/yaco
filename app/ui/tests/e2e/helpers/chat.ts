import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serverHome } from './cleanup'
import { RECORDS, toLines, type Provider } from './providerLog.mjs'
import { requireEphemeralHome, runTag, seedSession, type FixtureProject, type SeedSessionOpts } from './workspace'

export type { Provider } from './providerLog.mjs'

const FAKE_AGENT = fileURLToPath(new URL('./fakeAgent.mjs', import.meta.url))

type EventName = keyof (typeof RECORDS)['claude']

/** A live agent session as the server sees one: a state file, a provider log, and a
 *  tmux session with a process that takes input. */
export class FakeSession {
  readonly name: string
  readonly provider: Provider
  private readonly log: string
  private readonly path: string
  private n = 0

  constructor(project: FixtureProject, provider: Provider) {
    requireEphemeralHome() // Before the first write: a real home gets no fixture logs.
    this.name = `${provider}-${runTag()}`
    this.provider = provider
    this.path = project.path
    this.log = provider === 'claude'
      ? join(serverHome(), '.claude', 'projects', project.path.replace(/[^a-zA-Z0-9-]/g, '-'), `seed-${this.name}.jsonl`)
      : join(serverHome(), '.codex', 'sessions', '2026', '12', '23', `rollout-2026-12-23T09-00-00-seed-${this.name}.jsonl`)
    mkdirSync(dirname(this.log), { recursive: true })
    writeFileSync(this.log, '')
    this.setStatus('idle')
    execFileSync('tmux', ['new-session', '-d', '-s', this.name, '-x', '100', '-y', '30', process.execPath, FAKE_AGENT, provider, this.log])
  }

  setStatus(status: SeedSessionOpts['status'], extra: Partial<SeedSessionOpts> = {}): void {
    seedSession({
      handle: this.name, provider: this.provider, sessionPath: this.path,
      status, statusEnteredAt: new Date().toISOString(), ...extra,
    })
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

  dispose(): void {
    execFileSync('tmux', ['kill-session', '-t', `=${this.name}`])
    rmSync(join(requireEphemeralHome(), 'sessions', `${this.name}.json`), { force: true })
    rmSync(this.log, { force: true })
  }
}
