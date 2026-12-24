/** Runs the installed `yaco`. Each call but one that wants text has `--json`, so a
 *  failure is an envelope with a code. */

import { spawn } from 'node:child_process'
import type { Context } from 'hono'
import { fail } from './response'
import { buildChildProcessEnv } from './ssh-auth'
import { YACO_PATH } from './constants'

/** The CLI's rule for provider ids. */
export const CLI_NAME = /^[a-z0-9][a-z0-9_-]*$/

/** The CLI's rule for saved account names (an email, or a prefix of one). */
export const ACCOUNT_NAME = /^[a-z0-9][a-z0-9._@+~-]*$/

interface Failure { code: string; message: string; details?: unknown }

/** A `yaco` command that failed with its own error envelope. */
export class YacoCommandError extends Error {
  readonly code: string
  /** The message of the CLI, without the command around it. */
  readonly reason: string
  readonly details: unknown

  constructor(what: string, failure: Failure) {
    super(`yaco ${what} failed [${failure.code}]: ${failure.message}`)
    this.code = failure.code
    this.reason = failure.message
    this.details = failure.details
  }
}

/** The `{ok:false,error}` that a `--json` failure writes as its last line, or null. */
export function parseFailure(stderr: string): Failure | null {
  try {
    const { ok, error } = JSON.parse(stderr.trim().split('\n').at(-1)!) as { ok?: boolean; error?: Partial<Failure> }
    return ok === false && error?.message ? { code: error.code ?? 'INTERNAL', message: error.message, details: error.details } : null
  } catch {
    return null
  }
}

interface SpawnOptions { input?: string; cwd?: string }

/** The stdout of a command. A failure rejects with `exit <code>: <stderr>`. */
export async function spawnOutput(cmd: string, args: string[], timeoutMs: number, { input = '', cwd }: SpawnOptions = {}): Promise<string> {
  const childEnv = await buildChildProcessEnv()
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, {
      cwd,
      // What the app sends is from its user, also when an agent started this server.
      env: { ...childEnv, YACO_AGENT_SPAWNED_BY: 'user:web' },
    })
    let out = ''
    let err = ''
    proc.stdout.setEncoding('utf-8').on('data', (chunk: string) => { out += chunk })
    proc.stderr.setEncoding('utf-8').on('data', (chunk: string) => { err += chunk })
    const timer = setTimeout(() => { proc.kill(); reject(new Error(`${args.slice(0, 2).join(' ')} timed out`)) }, timeoutMs)
    proc.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(out)
      else reject(new Error(`exit ${code}: ${err}`))
    })
    proc.on('error', (e) => { clearTimeout(timer); reject(e) })
    proc.stdin.on('error', () => { /* closed before we could write; `close` reports why */ })
    proc.stdin.end(input)
  })
}

/** Run `yaco <args>`, which has `--json`, and return the `data` of its envelope. */
export async function runYacoJson(args: string[], timeoutMs: number, options?: SpawnOptions): Promise<unknown> {
  const what = args.slice(0, 2).join(' ')
  let raw: string
  try {
    raw = await spawnOutput(YACO_PATH, args, timeoutMs, options)
  } catch (e) {
    const failure = parseFailure((e as Error).message.replace(/^exit \d+: /, ''))
    throw failure ? new YacoCommandError(what, failure) : e
  }
  let envelope: { ok?: unknown; data?: unknown } | null = null
  try { envelope = JSON.parse(raw) } catch { /* reported below */ }
  if (envelope?.ok !== true) throw new Error(`unexpected yaco ${what} output: ${raw.slice(0, 200)}`)
  return envelope.data
}

const STATUS_BY_CODE: Record<string, 400 | 404 | 409 | 429> = {
  USAGE: 400,
  INVALID: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  LOCK: 409,
  RATE_LIMIT: 429,
}

export const statusOf = (error: YacoCommandError) => STATUS_BY_CODE[error.code] ?? 500

/** The HTTP answer for anything `runYacoJson` threw. A CLI error keeps its
 *  code in the body so the UI can tell LOCK from CONFLICT. */
export function failFromCliError(c: Context, error: unknown): Response {
  if (error instanceof YacoCommandError) {
    return fail(c, statusOf(error), error.reason, { code: error.code })
  }
  return fail(c, 500, error instanceof Error ? error.message : `HTTP route error: ${String(error)}`)
}
