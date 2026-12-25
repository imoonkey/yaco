import { spawn } from 'child_process'
import { discoverClipboardEnv } from './clipboard-env'

const SUPPORTED_IMAGE_MIMES = new Set([
  'image/png',
])

const MAX_CLIPBOARD_IMAGE_BYTES = 10 * 1024 * 1024

// `wl-paste`, the fallback of the agent, hangs on GNOME. So do not send Ctrl+V before the same
// `xclip -o` that the agent uses gives the whole image.
const VERIFY_ATTEMPTS = 12
const VERIFY_INTERVAL_MS = 60
const READ_TIMEOUT_MS = 800
/** The keys of the session wait behind the paste. */
const WRITE_TIMEOUT_MS = 5_000

export type ClipboardWriteErrorCode =
  | 'unsupported-mime'
  | 'too-large'
  | 'no-display'
  | 'tool-failed'

export class ClipboardWriteError extends Error {
  code: ClipboardWriteErrorCode
  constructor(code: ClipboardWriteErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

function readClipboardImageLength(mime: string, env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise(resolve => {
    const proc = spawn('xclip', ['-selection', 'clipboard', '-t', mime, '-o'], {
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    let length = 0
    let settled = false
    const settle = (n: number) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(n)
    }
    const timer = setTimeout(() => {
      proc.kill('SIGKILL')
      settle(-1)
    }, READ_TIMEOUT_MS)
    proc.stdout?.on('data', chunk => { length += chunk.length })
    proc.on('error', () => settle(-1))
    proc.on('exit', code => settle(code === 0 ? length : -1))
  })
}

async function verifyClipboardImage(mime: string, expected: number, env: NodeJS.ProcessEnv): Promise<void> {
  for (let attempt = 0; attempt < VERIFY_ATTEMPTS; attempt++) {
    if (await readClipboardImageLength(mime, env) === expected) return
    await delay(VERIFY_INTERVAL_MS)
  }
  throw new ClipboardWriteError('tool-failed', `Clipboard image not readable after write (expected ${expected} bytes)`)
}

// xclip goes on as a daemon that serves the data, so the end of its process does not mean that the
// image can be read.
export function writeImageToClipboard(mime: string, bytes: Buffer): Promise<void> {
  if (!SUPPORTED_IMAGE_MIMES.has(mime)) {
    return Promise.reject(new ClipboardWriteError('unsupported-mime', `Unsupported clipboard image MIME: ${mime}`))
  }
  if (bytes.length > MAX_CLIPBOARD_IMAGE_BYTES) {
    return Promise.reject(new ClipboardWriteError('too-large', `Clipboard image exceeds ${MAX_CLIPBOARD_IMAGE_BYTES} bytes (got ${bytes.length})`))
  }

  const clipboardEnv = discoverClipboardEnv()
  const env = { ...process.env, ...clipboardEnv }
  if (!env.DISPLAY || !env.XAUTHORITY) {
    return Promise.reject(new ClipboardWriteError('no-display', 'No graphical session detected for clipboard write'))
  }

  return new Promise((resolve, reject) => {
    const proc = spawn('xclip', ['-selection', 'clipboard', '-t', mime, '-i'], {
      env,
      stdio: ['pipe', 'ignore', 'pipe'],
    })
    let stderr = ''
    proc.stderr?.on('data', chunk => { stderr += chunk.toString() })
    const timer = setTimeout(() => {
      proc.kill('SIGKILL')
      reject(new ClipboardWriteError('tool-failed', `xclip: no answer in ${WRITE_TIMEOUT_MS} ms`))
    }, WRITE_TIMEOUT_MS)
    proc.on('error', err => {
      clearTimeout(timer)
      reject(new ClipboardWriteError('tool-failed', `xclip spawn failed: ${err.message}`))
    })
    // `close` has all of stderr, but it does not come while the daemon of a good xclip runs.
    proc.on('close', code => {
      clearTimeout(timer)
      if (code !== 0) reject(new ClipboardWriteError('tool-failed', `xclip exited ${code}: ${stderr.trim() || '(no stderr)'}`))
    })
    proc.on('exit', code => {
      if (code !== 0) return
      clearTimeout(timer)
      verifyClipboardImage(mime, bytes.length, env).then(resolve, reject)
    })
    proc.stdin?.on('error', () => { /* `exit` tells why */ })
    proc.stdin?.end(bytes)
  })
}
