import 'dotenv/config'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { serve } from '@hono/node-server'
import { WebSocketServer, WebSocket } from 'ws'
import type { IncomingMessage } from 'http'
import { isIP } from 'node:net'
import { extname, join, resolve, sep } from 'node:path'
import { readFile, stat } from 'node:fs/promises'
import { projectRoutes } from './routes/projects.js'
import { sessionRoutes } from './routes/sessions.js'
import { uploadRoutes } from './routes/uploads.js'
import { fileRoutes } from './routes/files.js'
import { gitRoutes } from './routes/git.js'
import { notificationRoutes } from './routes/notifications.js'
import { pushRoutes } from './routes/push.js'
import { uiStateRoutes } from './routes/ui-state.js'
import { attentionRoutes } from './routes/attention.js'
import { browseRoutes } from './routes/browse.js'
import { voiceRoutes } from './routes/voice.js'
import { searchRoutes } from './routes/search.js'
import { autocompleteRoutes } from './routes/autocomplete.js'
import { taskRoutes } from './routes/tasks.js'
import { usageRoutes } from './routes/usage.js'
import { accountsRoutes } from './routes/accounts.js'
import { scheduleRoutes } from './routes/schedules.js'
import { worktreeRoutes } from './routes/worktrees.js'
import { wechatRoutes } from './routes/wechat.js'
import { whatsappRoutes } from './routes/whatsapp.js'
import { pageHeaders, requireAllowedHost, requireAllowedOrigin } from './middleware/origin.js'
import { PACKAGE_ROOT } from './package-root.js'
import { ensureYacoHome, getYacoHome } from 'yaco-cli/core/paths'
import { loadProjects } from './lib/projects.js'
import { pickEncoding, appendVary } from './lib/static-encoding.js'
import { createRequestGuard } from './lib/origin.js'
import {
  CODEX_VOICE_MAX_PENDING_BYTES,
  createCodexVoiceStreamBridge,
} from './lib/codex-voice-stream.js'
import { startSessionReconciler, stopSessionReconciler } from './lib/session-reconciler.js'
import { startProjectWatchers, stopProjectWatchers } from './lib/project-watcher.js'
import { startScheduler, stopScheduler } from './lib/scheduler.js'
import { stopChatWatches } from './lib/chat-watch.js'
import { startLiveText, stopLiveText } from './lib/live-text-lease.js'
import { startAttentionEngine, stopAttentionEngine } from './lib/attention-runtime.js'
import { isKeyLocked, withKeyedLock } from './lib/keyed-lock.js'
import { emitRefresh } from './lib/notify.js'
import { sendNotifications } from './lib/notify-socket.js'
import { fail } from './lib/response.js'
import { gzipJson } from './middleware/gzip-json.js'
import { initWeChat, shutdownWeChat } from './lib/wechat/index.js'
import { initWhatsApp, shutdownWhatsApp } from './lib/whatsapp/index.js'
import { readChannelEnabled } from './lib/channels/enabled.js'
import {
  attachSession,
  currentSessionName,
  pasteTextToSession,
  reconcileShellSessionExit,
  setShellSessionChangeCallback,
  TerminalTextPasteError,
} from './lib/terminal.js'
import { writeImageToClipboard, ClipboardWriteError } from './lib/clipboard-write.js'
import { makeSpawnHelperExecutable } from './lib/spawn-helper.js'
import { sweepUploads } from './lib/uploads.js'
import { PtyCapacityError, sweep, PTY_SWEEP_INTERVAL_MS } from './lib/pty-capacity.js'
import { versionNotice } from './lib/version-notice.js'
import { SESSION_NAME_RE } from './lib/session-names.js'
import { DEFAULT_TERMINAL_COLS, DEFAULT_TERMINAL_ROWS, MAX_TERMINAL_COLS, MAX_TERMINAL_ROWS, UPLOAD_SWEEP_INTERVAL_MS, WS_PING_INTERVAL_MS } from './lib/constants.js'
import {
  TerminalOscColorResponder,
  parseTerminalPalette,
  shouldAnswerTerminalOscColor,
  terminalPaletteFromSearchParams,
  type TerminalPalette,
} from './lib/terminal-osc.js'
import { claimWindow, releasePty, resizePty, writePty, type Pty } from './lib/pty-io'

const { isAllowedOrigin, isAllowedHost } = createRequestGuard(process.env)

// Built UI to serve. It ships inside this package at `<package-root>/ui`, which
// is also where `app/ui`'s vite build writes from a checkout, so one path is
// right in both. e2e overrides it via YACO_UI_DIST so an isolated run serves its
// own build without clobbering that one.
const UI_DIST_DIR = process.env.YACO_UI_DIST
  ? resolve(process.env.YACO_UI_DIST)
  : join(PACKAGE_ROOT, 'ui')
const MIME_TYPES = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
])

function resolveUiPath(pathname: string): string | null {
  try {
    const decoded = decodeURIComponent(pathname)
    const relativePath = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '')
    const resolved = resolve(UI_DIST_DIR, relativePath)
    const rootPrefix = `${UI_DIST_DIR}${sep}`
    if (resolved !== UI_DIST_DIR && !resolved.startsWith(rootPrefix)) return null
    return resolved
  } catch {
    return null
  }
}

function getContentType(filePath: string): string {
  return MIME_TYPES.get(extname(filePath)) ?? 'application/octet-stream'
}

async function serveUiFile(
  pathname: string,
  acceptEncoding?: string | null,
): Promise<Response | null> {
  const filePath = resolveUiPath(pathname)
  if (!filePath) return new Response('Not found', { status: 404 })

  // Reject direct requests for precompressed siblings. Check the RESOLVED
  // path (post-decode), not the raw URL — `/assets/foo.js%2ebr` would
  // otherwise decode to `foo.js.br` and bypass this guard.
  if (filePath.endsWith('.br') || filePath.endsWith('.gz')) {
    return new Response('Not found', { status: 404 })
  }

  const [brExists, gzExists] = await Promise.all([
    stat(`${filePath}.br`).then(() => true, () => false),
    stat(`${filePath}.gz`).then(() => true, () => false),
  ])

  let picked = pickEncoding(acceptEncoding, { br: brExists, gz: gzExists })
  const sourcePath =
    picked === 'br' ? `${filePath}.br` : picked === 'gzip' ? `${filePath}.gz` : filePath

  let body: Buffer<ArrayBuffer>
  try {
    body = await readFile(sourcePath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    // If a compressed sibling vanished between stat and read (e.g. a live
    // `npm run build` rebuilt dist mid-request), fall back to the canonical
    // file. ENOENT on the canonical file is a genuine miss.
    if (sourcePath === filePath) return null
    try {
      body = await readFile(filePath)
      picked = 'identity'
    } catch (fallbackError) {
      if ((fallbackError as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw fallbackError
    }
  }

  // Content-Type ALWAYS from the BASE filename — `.br`/`.gz` are
  // content-encoding markers, not media types.
  const headers = new Headers({
    'Content-Type': getContentType(filePath),
    'Cache-Control': pathname.startsWith('/assets/')
      ? 'public, max-age=31536000, immutable'
      : 'no-cache',
  })
  if (picked !== 'identity') {
    headers.set('Content-Encoding', picked === 'br' ? 'br' : 'gzip')
  }
  appendVary(headers, 'Accept-Encoding')
  // Content-Length is derived by @hono/node-server from the Uint8Array
  // body — do not set it manually.
  return new Response(body, { headers })
}

async function serveUiApp(
  pathname: string,
  acceptEncoding?: string | null,
): Promise<Response> {
  const direct = await serveUiFile(pathname, acceptEncoding)
  if (direct) return direct

  if (pathname !== '/' && extname(pathname)) {
    return new Response('Not found', { status: 404 })
  }

  const indexFile = await serveUiFile('/', acceptEncoding)
  if (indexFile) return indexFile

  return new Response(
    'YACO UI build not found. Run `npm run build` from the repo root before using the backend as the app entrypoint.',
    {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    },
  )
}

const app = new Hono()

app.use('*', pageHeaders)
app.use('*', requireAllowedHost(isAllowedHost))
app.use('*', cors({
  origin: (origin, c) => isAllowedOrigin(origin, c.req.header('host')) ? origin : undefined,
}))
app.use('/api/*', requireAllowedOrigin(isAllowedOrigin))
app.use('/api/*', gzipJson)

app.route('/api/projects', projectRoutes)
app.route('/api/sessions', sessionRoutes)
app.route('/api/uploads', uploadRoutes)
app.route('/api/files', fileRoutes)
app.route('/api/git', gitRoutes)
app.route('/api/notifications', notificationRoutes)
app.route('/api/push', pushRoutes)
app.route('/api/ui-state', uiStateRoutes)
app.route('/api/attention', attentionRoutes)
app.route('/api/browse', browseRoutes)
app.route('/api/voice', voiceRoutes)
app.route('/api/search', searchRoutes)
app.route('/api/autocomplete', autocompleteRoutes)
app.route('/api/tasks', taskRoutes)
app.route('/api/usage', usageRoutes)
app.route('/api/accounts', accountsRoutes)
app.route('/api/schedules', scheduleRoutes)
app.route('/api/worktrees', worktreeRoutes)
app.route('/api/wechat', wechatRoutes)
app.route('/api/whatsapp', whatsappRoutes)

app.get('/api/health', (c) => c.json({ ok: true }))
app.get('/api/version', async (c) => c.json({ notice: await versionNotice() }))
app.all('/api/*', (c) => fail(c, 404, `no API route ${c.req.method} ${c.req.path}`))
app.get('*', async (c) => serveUiApp(c.req.path, c.req.header('accept-encoding')))

const port = Number(process.env.WORKFLOW_PORT ?? 3001)
const listenAddress = process.env.YACO_LISTEN_ADDRESS || undefined // All interfaces.

function urlHost(address: string): string {
  return address.includes(':') ? `[${address}]` : address
}

async function startRuntime(): Promise<void> {
  const projects = await loadProjects()
  startSessionReconciler()
  await startProjectWatchers(projects)
  // Attention engine (Facet B): boot reconciliation + change-driven edges.
  // Started after the watchers so their notify hooks reach a live engine.
  await startAttentionEngine()
  startScheduler()
  deleteOldUploads()
  setInterval(deleteOldUploads, UPLOAD_SWEEP_INTERVAL_MS).unref()
  setShellSessionChangeCallback(() => emitRefresh('sessions'))

  const channels = readChannelEnabled()
  if (channels.wechat) {
    await initWeChat()
  }

  if (channels.whatsapp) {
    // Don't await — WhatsApp init can take 10-30s while puppeteer launches Chrome
    // and the LocalAuth session reconnects. Fire-and-forget so the HTTP server
    // becomes available immediately; status route reports progress.
    void initWhatsApp()
  }
}

function deleteOldUploads(): void {
  sweepUploads().catch((err) => console.error('[uploads] cannot delete old images:', err))
}

if (listenAddress && !isIP(listenAddress)) {
  console.error(`[startup] YACO_LISTEN_ADDRESS=${listenAddress} is not an IP address. Use one without a port, such as 127.0.0.1.`)
  process.exit(1)
}

// Bootstrap the YACO runtime dir before binding the HTTP port.
// Top-level await is supported (ES2022 + ESNext modules).
try {
  if (!ensureYacoHome()) console.warn(`[startup] other users can open ${getYacoHome()}, and only its owner can close it`)
  makeSpawnHelperExecutable()
  await startLiveText() // Before the first chat read makes a file.
} catch (err) {
  console.error('[startup] bootstrap failed:', err)
  process.exit(1)
}

// Start HTTP server
const server = serve({ fetch: app.fetch, port, hostname: listenAddress }, () => {
  console.log(`YACO server running on http://${listenAddress ? urlHost(listenAddress) : 'localhost'}:${port}${listenAddress ? '' : ' (all interfaces)'}`)
  void startRuntime().catch((err) => {
    console.error('[startup] runtime init failed:', err)
    cleanupTerminalResources()
    server.close(() => process.exit(1))
    setTimeout(() => process.exit(1), 1000).unref()
  })
})

server.on('error', (err: NodeJS.ErrnoException) => {
  if (listenAddress && ['EADDRNOTAVAIL', 'EINVAL'].includes(err.code ?? '')) {
    console.error(`[startup] YACO_LISTEN_ADDRESS=${listenAddress} is not an address of this computer (${err.code})`)
  } else {
    console.error(`[startup] failed to listen on port ${port}:`, err)
  }
  process.exit(1)
})

// WebSocket server on the same HTTP server
const wss = new WebSocketServer({ noServer: true })
const voiceWss = new WebSocketServer({
  noServer: true,
  maxPayload: CODEX_VOICE_MAX_PENDING_BYTES,
})
const voiceBridge = createCodexVoiceStreamBridge()
const notifyWss = new WebSocketServer({ noServer: true, maxPayload: 1024 })
type PtySubscription = ReturnType<Pty['onData']>

type TerminalConnection = {
  sessionName: string
  proc: Pty
  dataSub: PtySubscription
  exitSub: PtySubscription
  alive: boolean
}

const connections = new Map<WebSocket, TerminalConnection>()
// Serialize pastes per terminal session. For images, a rapid re-paste must never
// spawn a second xclip owner while the previous one is still being read — that
// churn is what makes the agent's `xclip -o` read fail and fall through to the
// wl-paste path that hangs on Mutter's X11->Wayland bridge. For text, tmux
// load-buffer/paste-buffer is a multi-step subprocess sequence, so two overlapping
// pastes could otherwise interleave in the pane.
const pasteKey = (sessionName: string): string => `paste ${sessionName}`

function queuePaste(sessionName: string, run: () => Promise<void>): void {
  void withKeyedLock(pasteKey(sessionName), run)
}
// After Ctrl+V the agent reads the clipboard asynchronously and gives no
// signal when it is done, so we hold the queue this long before the next paste
// may replace the X11 owner. This is a best-effort bound, not a hard guarantee:
// the agent's `xclip -o` read is well under this in practice (tens of ms), but
// a paste arriving after the agent stalls past the window could still race.
const IMAGE_PASTE_READ_WINDOW_MS = 500

function cleanupConnection(ws: WebSocket): void {
  const conn = connections.get(ws)
  if (!conn) return
  connections.delete(ws)
  conn.dataSub.dispose()
  conn.exitSub.dispose()
  releasePty(conn.proc)
  console.log(`[ws] terminal detached: ${conn.sessionName}`)
}

// Ping all connected WebSocket clients periodically to detect dead connections.
// Without this, dead connections linger for ~2h (TCP keepalive) leaking PTY FDs.
const pingInterval = setInterval(() => {
  for (const [ws, conn] of connections) {
    if (!conn.alive) {
      ws.terminate()
      continue
    }
    conn.alive = false
    ws.ping()
  }
}, WS_PING_INTERVAL_MS)
pingInterval.unref()

/** Close + clean up every tmux attach. The tmux sessions keep running. */
function drainAttaches(): void {
  const drained = connections.size
  for (const ws of connections.keys()) {
    try { ws.close(4002, 'pty_capacity') } catch { /* noop */ }
    cleanupConnection(ws)
  }
  if (drained > 0) console.warn(`[pty] drained ${drained} attach(es)`)
}

const sweepInterval = setInterval(() => {
  void sweep({ onDrain: drainAttaches })
}, PTY_SWEEP_INTERVAL_MS)
sweepInterval.unref()

server.on('upgrade', (req: IncomingMessage, socket, head) => {
  const url = URL.parse(req.url ?? '', `http://localhost:${port}`)
  if (!url || !isAllowedHost(req.headers.host) || !isAllowedOrigin(req.headers.origin, req.headers.host)) {
    socket.destroy()
    return
  }

  if (url.pathname === '/ws/voice/codex') {
    voiceWss.handleUpgrade(req, socket, head, (ws) => {
      voiceBridge.accept(ws)
    })
    return
  }

  if (url.pathname === '/ws/notifications') {
    notifyWss.handleUpgrade(req, socket, head, sendNotifications)
    return
  }

  const sessionName = url.pathname.slice('/ws/terminal/'.length)
  if (!url.pathname.startsWith('/ws/terminal/') || !SESSION_NAME_RE.test(sessionName)) {
    socket.destroy()
    return
  }

  const cols = Math.max(1, Math.min(MAX_TERMINAL_COLS, Number(url.searchParams.get('cols')) || DEFAULT_TERMINAL_COLS))
  const rows = Math.max(1, Math.min(MAX_TERMINAL_ROWS, Number(url.searchParams.get('rows')) || DEFAULT_TERMINAL_ROWS))

  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req, sessionName, cols, rows, terminalPaletteFromSearchParams(url.searchParams))
  })
})

wss.on('connection', async (ws: WebSocket, _req: IncomingMessage, requestedName: string, cols: number, rows: number, initialPalette: TerminalPalette) => {
  // The client can send from the moment the socket opens. Nothing is read until the
  // handlers below are there, else that input is lost.
  ws.pause()
  const sessionName = await currentSessionName(requestedName)
  let proc: Pty
  try {
    proc = await attachSession(sessionName, cols, rows)
  } catch (err) {
    ws.resume()
    if (err instanceof PtyCapacityError) {
      console.warn(`[ws] pty capacity reject: ${sessionName}`)
      try { ws.close(4002, 'pty_capacity') } catch { /* noop */ }
      return
    }
    console.error(`[ws] failed to attach: ${sessionName}`, err)
    try { ws.close(4003, 'attach_failed') } catch { /* noop */ }
    return
  }

  // The client can disconnect while the attach is in flight; without this the
  // PTY would be orphaned, since no 'close' handler is registered yet.
  if (ws.readyState !== WebSocket.OPEN) {
    releasePty(proc)
    return
  }

  const oscResponder = new TerminalOscColorResponder(
    shouldAnswerTerminalOscColor(sessionName),
    initialPalette,
  )

  const forward = (data: string) => {
    const result = oscResponder.handle(data)
    for (const response of result.responses) writePty(proc, response)
    if (result.output && ws.readyState === WebSocket.OPEN) ws.send(result.output)
  }

  // Subscribed on the microtask that resumed the await above, so tmux's attach
  // repaint — the first pty I/O turn — lands here rather than in the void.
  const dataSub = proc.onData(forward)

  const exitSub = proc.onExit(() => {
    void reconcileShellSessionExit(sessionName).catch(err => {
      console.warn(`[ws] failed to reconcile shell exit for ${sessionName}:`, err)
    })
    if (ws.readyState === WebSocket.OPEN) ws.close(4001, 'session_ended')
    cleanupConnection(ws)
  })

  const conn: TerminalConnection = {
    sessionName,
    proc,
    dataSub,
    exitSub,
    alive: true,
  }
  connections.set(ws, conn)
  ws.on('pong', () => { conn.alive = true })
  console.log(`[ws] terminal attached: ${sessionName} (pid=${proc.pid})`)

  ws.on('message', (raw) => {
    if (!connections.has(ws)) return
    const str = raw.toString()
    if (str[0] === '{') {
      try {
        const msg = JSON.parse(str)
        if (msg.type === 'resize') {
          resizePty(proc, msg.cols, msg.rows)
          if (msg.claim === true) claimWindow(proc)
          // Shows nothing in the terminal, and tells the page that this socket is alive.
          if (ws.readyState === WebSocket.OPEN) ws.send('')
          return
        }
        if (msg.type === 'terminal-theme') {
          const palette = parseTerminalPalette(msg)
          if (palette) writePty(proc, oscResponder.updatePalette(palette))
          return
        }
        if (msg.type === 'input') {
          // A paste goes through tmux and is slower than a key: keys behind it wait.
          if (isKeyLocked(pasteKey(sessionName))) queuePaste(sessionName, async () => { if (connections.has(ws)) writePty(proc, msg.data) })
          else writePty(proc, msg.data)
          return
        }
        if (msg.type === 'text-paste' && typeof msg.data === 'string') {
          const text = msg.data
          queuePaste(sessionName, async () => {
            try {
              await pasteTextToSession(sessionName, text)
            } catch (err: unknown) {
              const message = err instanceof TerminalTextPasteError ? `${err.code}: ${err.message}` : String(err)
              console.warn(`[ws] text-paste failed for ${sessionName}: ${message}`)
              if (!(err instanceof TerminalTextPasteError && err.code === 'too-large')) {
                writePty(proc, text)
              }
            }
          })
          return
        }
        if (msg.type === 'image-paste' && typeof msg.mime === 'string' && typeof msg.base64 === 'string') {
          // Mirror the laptop's clipboard image into the desktop's X11 CLIPBOARD,
          // then send Ctrl+V so the focused TUI agent (Claude Code, Codex) reads
          // the bytes back via `xclip -o`. writeImageToClipboard only resolves
          // once that read is verified serving, so we never send Ctrl+V into a
          // stale/empty selection (which would send the agent to its hanging
          // wl-paste fallback). Serialized per session so re-pastes don't race.
          const mime = msg.mime
          const bytes = Buffer.from(msg.base64, 'base64')
          queuePaste(sessionName, async () => {
            try {
              await writeImageToClipboard(mime, bytes)
              writePty(proc, '\x16')
              // Keep the queue pending across the agent's read so a back-to-back
              // paste can't replace the X11 owner while it is still being read.
              await new Promise(resolve => setTimeout(resolve, IMAGE_PASTE_READ_WINDOW_MS))
            } catch (err: unknown) {
              const message = err instanceof ClipboardWriteError ? `${err.code}: ${err.message}` : String(err)
              console.warn(`[ws] image-paste failed for ${sessionName}: ${message}`)
            }
          })
          return
        }
      } catch { /* not JSON */ }
    }
    writePty(proc, str)
  })

  ws.on('close', () => cleanupConnection(ws))

  ws.on('error', (err) => {
    console.error(`[ws] terminal error: ${sessionName}`, err)
    cleanupConnection(ws)
    try { ws.close() } catch { /* noop */ }
  })
  ws.resume()
})

// On server shutdown, destroy all PTY attach processes to avoid orphaned
// tmux-client PTYs that leak /dev/ttys devices over repeated dev restarts.
// This only kills attach clients — tmux sessions themselves keep running.
let cleanedUp = false
function cleanupTerminalResources(): void {
  if (cleanedUp) return
  cleanedUp = true
  voiceBridge.close()
  voiceWss.close()
  clearInterval(pingInterval)
  clearInterval(sweepInterval)
  stopSessionReconciler()
  stopAttentionEngine()
  stopProjectWatchers()
  stopScheduler()
  stopChatWatches()
  void stopLiveText()
  shutdownWeChat()
  for (const ws of [...connections.keys()]) {
    cleanupConnection(ws)
    ws.terminate()
  }
}

// Async shutdown sequence: must await Puppeteer's client.destroy() so the
// headless Chrome holding the WhatsApp LocalAuth userDataDir releases its
// SingletonLock before the node process exits. Without this, tsx watch
// reloads leak orphan Chromes that block the next initWhatsApp.
async function shutdownGracefully(): Promise<void> {
  cleanupTerminalResources()
  await stopLiveText()
  try { await shutdownWhatsApp() }
  catch (e) { console.error('[shutdown] whatsapp:', e) }
}

for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
  process.on(signal, () => {
    void shutdownGracefully().finally(() => process.exit(0))
  })
}

process.on('exit', () => {
  cleanupTerminalResources()
})

// When the reader of the log is gone, each line fails. Without these handlers the failure
// is an uncaught exception, which logs a line, and the server does nothing else.
for (const log of [process.stdout, process.stderr]) log.on('error', () => {})

process.on('unhandledRejection', (reason, promise) => {
  console.error('[unhandledRejection]', reason instanceof Error ? reason.stack : reason, promise)
})

process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err.stack || err)
})
