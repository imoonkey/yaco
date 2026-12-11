import { spawn } from 'node:child_process'
import type { Context } from 'hono'
import { fail } from './response'
import { buildChildProcessEnv } from './ssh-auth'
import { YACO_PATH } from './constants'

type StatusCode = 400 | 404 | 409 | 429 | 500

/** The CLI's rule for provider ids. */
export const CLI_NAME = /^[a-z0-9][a-z0-9_-]*$/

/** The CLI's rule for saved account names (an email, or a prefix of one). */
export const ACCOUNT_NAME = /^[a-z0-9][a-z0-9._@+~-]*$/

export interface CliFailure {
  code: string
  message: string
  details?: unknown
}

/** A `{ok:false,error}` envelope from the yaco CLI. */
export class CliEnvelopeError extends Error {
  code: string
  details?: unknown

  constructor(error: CliFailure) {
    super(error.message)
    this.name = 'CliEnvelopeError'
    this.code = error.code
    this.details = error.details
  }
}

interface RawCliEnvelope {
  ok: boolean
  data?: unknown
  error?: {
    code?: string
    message?: string
    details?: unknown
  }
}

function parseYacoEnvelope(raw: string, label: string): unknown {
  const parsed = JSON.parse(raw) as RawCliEnvelope
  if (typeof parsed !== 'object' || parsed === null || !('ok' in parsed)) {
    throw new Error(`unexpected ${label} output: ${raw.slice(0, 200)}`)
  }
  if (parsed.ok === false) {
    const code = typeof parsed.error?.code === 'string' ? parsed.error.code : 'INTERNAL'
    const message = typeof parsed.error?.message === 'string' ? parsed.error.message : `${label} failed`
    throw new CliEnvelopeError({ code, message, details: parsed.error?.details })
  }
  if (parsed.ok !== true || !('data' in parsed)) {
    throw new Error(`unexpected ${label} output: ${raw.slice(0, 200)}`)
  }
  return parsed.data
}

function parseFailureEnvelope(raw: string): CliFailure | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = JSON.parse(trimmed) as RawCliEnvelope
    if (!parsed || typeof parsed !== 'object' || parsed.ok !== false) return null
    const code = typeof parsed.error?.code === 'string' ? parsed.error.code : undefined
    const message = typeof parsed.error?.message === 'string' ? parsed.error.message : undefined
    if (!code || !message) return null
    return { code, message, details: parsed.error?.details }
  } catch {
    return null
  }
}

/** Run `yaco <args>` (which must include `--json`) and return the envelope's `data`. */
export async function runYacoJson(args: string[], timeoutMs: number): Promise<unknown> {
  const label = `yaco ${args.slice(0, 2).join(' ')}`
  const raw = await new Promise<string>((resolve, reject) => {
    const proc = spawn(YACO_PATH, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: buildChildProcessEnv(),
    })
    let out = ''
    let err = ''
    const timer = setTimeout(() => {
      proc.kill()
      reject(new Error(`${label} command timed out`))
    }, timeoutMs)

    proc.stdout.on('data', (chunk) => { out += chunk.toString() })
    proc.stderr.on('data', (chunk) => { err += chunk.toString() })

    proc.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) {
        resolve(out)
        return
      }
      const failure = parseFailureEnvelope(err)
      if (failure) {
        reject(new CliEnvelopeError(failure))
        return
      }
      reject(new Error(`${label} command failed [${code ?? 'unknown'}]: ${err || 'process exited with no output'}`))
    })

    proc.on('error', (procErr) => {
      clearTimeout(timer)
      reject(procErr)
    })
  })

  return parseYacoEnvelope(raw, label)
}

const STATUS_BY_CODE: Record<string, StatusCode> = {
  USAGE: 400,
  INVALID: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  LOCK: 409,
  RATE_LIMIT: 429,
}

/** The HTTP answer for anything `runYacoJson` threw. A CLI error keeps its
 *  code in the body so the UI can tell LOCK from CONFLICT. */
export function failFromCliError(c: Context, error: unknown): Response {
  if (error instanceof CliEnvelopeError) {
    return fail(c, STATUS_BY_CODE[error.code] ?? 500, error.message, { code: error.code })
  }
  return fail(c, 500, error instanceof Error ? error.message : `HTTP route error: ${String(error)}`)
}
