import { writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { login as sdkLogin } from 'weixin-agent-sdk'
import { initWeChat, isInitialized } from './index'
import { channelScopeDir } from 'yaco-cli/core/paths'

export type LoginPhase = 'idle' | 'awaiting-qr' | 'awaiting-scan' | 'logged-in' | 'failed'

export interface LoginState {
  phase: LoginPhase
  /** Block characters: it needs a monospace font. */
  qrAscii?: string
  accountId?: string
  error?: string
  startedAt?: string
  updatedAt?: string
}

const QR_DIR = channelScopeDir('wechat')
const QR_FILE = join(QR_DIR, 'qr.txt')

let state: LoginState = { phase: 'idle' }
let inflight: Promise<void> | null = null
/** Each start and each cancel raises it. The login of the SDK has no abort and waits until
 * someone scans, so a cancelled one goes on, but must not change the state or the channel. */
let generation = 0

export function getLoginState(): LoginState {
  return { ...state }
}

function setState(patch: Partial<LoginState>): void {
  state = { ...state, ...patch, updatedAt: new Date().toISOString() }
}

function isQrLine(s: string): boolean {
  return /[▀▄█▐▖-▟]/.test(s)
}

async function persistQrText(text: string): Promise<void> {
  if (!existsSync(QR_DIR)) await mkdir(QR_DIR, { recursive: true })
  await writeFile(QR_FILE, text, 'utf-8')
}

/** Returns at once, and does nothing while a login runs. */
export function startLogin(): LoginState {
  if (inflight) return getLoginState()

  const gen = ++generation
  const isStale = (): boolean => gen !== generation

  setState({
    phase: 'awaiting-qr',
    startedAt: new Date().toISOString(),
    qrAscii: undefined,
    accountId: undefined,
    error: undefined,
  })

  // Before the first await, so that two callers cannot both pass.
  let resolve!: () => void
  inflight = new Promise<void>((r) => { resolve = r })

  void (async () => {
    // The SDK writes the QR with console.log(qr), not through our log callback.
    const origConsoleLog = console.log
    let qrCapture = ''
    let pendingFlush: NodeJS.Timeout | null = null

    const flushQr = () => {
      pendingFlush = null
      if (isStale() || !qrCapture) return
      const captured = qrCapture
      setState({ phase: 'awaiting-qr', qrAscii: captured })
      void persistQrText(captured).catch(() => undefined)
      // A new QR starts here.
      qrCapture = ''
    }

    console.log = ((...args: unknown[]) => {
      const msg = args.map(a => typeof a === 'string' ? a : String(a)).join(' ')
      if (isQrLine(msg)) {
        qrCapture = qrCapture ? `${qrCapture}\n${msg}` : msg
        if (pendingFlush) clearTimeout(pendingFlush)
        pendingFlush = setTimeout(flushQr, 100)
      }
      origConsoleLog.apply(console, args as [unknown, ...unknown[]])
    }) as typeof console.log

    try {
      const accountId = await sdkLogin({
        log: (msg) => {
          console.log(`[wechat-login] ${msg}`)
          if (!isStale() && /scanned|已扫码|已扫描/.test(msg)) {
            setState({ phase: 'awaiting-scan' })
          }
        },
      })
      // A cancelled login must not start the channel that the user stopped.
      if (isStale()) return
      setState({ phase: 'logged-in', accountId, qrAscii: undefined })
      if (!isInitialized()) {
        await initWeChat()
      }
    } catch (err) {
      if (isStale()) return
      console.error('[wechat-login] flow failed:', err)
      setState({ phase: 'failed', error: (err as Error).message })
    } finally {
      if (pendingFlush) clearTimeout(pendingFlush)
      // A stale login would put back an old `console.log` over the one of a newer login.
      if (!isStale()) {
        console.log = origConsoleLog
        inflight = null
      }
      resolve()
    }
  })()

  return getLoginState()
}

/** Does not log out. A stop always wins over a login that runs: that one can wait for a scan
 * without end. */
export function resetLoginState(): void {
  generation += 1
  inflight = null
  state = { phase: 'idle' }
}
