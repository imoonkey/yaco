import type { Client, Message } from 'whatsapp-web.js'
import { spawnSync } from 'node:child_process'
import { readlinkSync, readFileSync, unlinkSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { withKeyedLock } from '../keyed-lock'
import { createRouter, type ChannelReply } from '../channels/router'
import { sweepStaleTaps, shutdownAllTaps } from '../channels/pty-tap'
import { whatsappStore } from './state'
import { authorize, getAuthSnapshot, ensureAuthLoaded } from './auth'
import { loadWweb, WHATSAPP_MISSING_DEPENDENCY, type WwebModule } from './load'
import { channelScopeDir } from 'yaco-cli/core/paths'

const SESSION_DIR = join(channelScopeDir('whatsapp'), 'session')
const PROFILE_DIR = join(SESSION_DIR, 'session')

/** Chrome does not start while the lock of an orphan is there. Kill the orphan only when its
 * command line names our profile. */
function cleanupStaleChromeSingleton(): void {
  if (!existsSync(PROFILE_DIR)) return
  const lockPath = join(PROFILE_DIR, 'SingletonLock')
  let target: string | null = null
  try { target = readlinkSync(lockPath) } catch { /* no symlink → nothing to do */ }

  if (target) {
    const m = /-(\d+)$/.exec(target)
    const pid = m ? Number(m[1]) : null
    if (pid && pid > 0) {
      let cmdline = ''
      try { cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8') } catch { /* dead pid or non-linux */ }
      if (cmdline.includes(PROFILE_DIR)) {
        try {
          process.kill(pid, 'SIGTERM')
          const deadline = Date.now() + 1000
          while (Date.now() < deadline) {
            try { readFileSync(`/proc/${pid}/cmdline`) } catch { break }
          }
          try { readFileSync(`/proc/${pid}/cmdline`); process.kill(pid, 'SIGKILL') } catch { /* gone */ }
          console.warn(`[whatsapp] killed orphan Chrome pid=${pid} holding SingletonLock`)
        } catch (e) {
          console.warn(`[whatsapp] failed to kill orphan Chrome pid=${pid}:`, e)
        }
      }
    }
  }

  for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    try { unlinkSync(join(PROFILE_DIR, f)) } catch { /* ignore */ }
  }
}

export type WhatsAppPhase = 'idle' | 'awaiting-qr' | 'authenticating' | 'ready' | 'failed' | 'disconnected'

export interface WhatsAppLoginState {
  phase: WhatsAppPhase
  qrAscii?: string
  qrRaw?: string
  error?: string
  startedAt?: string
  updatedAt?: string
  ready: boolean
  boundChat?: string
  discoveryMode: boolean
}

let client: Client | null = null
let state: WhatsAppLoginState = { phase: 'idle', ready: false, discoveryMode: false }
let initInflight: Promise<void> | null = null
/** `client` is not set while the module loads, so a stop finds nothing to destroy then. The start
 * sees by this number that it must not go on. */
let stopGeneration = 0
/** The next session uses the same profile directory, so each start waits until the browser gave
 * it back. */
let teardown: Promise<void> = Promise.resolve()
let myJid: string | null = null

const ENDED_BY_USER = new Set(['LOGOUT', 'UNPAIRED', 'UNPAIRED_IDLE'])
const RECONNECT_MIN_MS = 60_000
const RECONNECT_MAX_MS = 60 * 60_000
/** After a lost connection. Null for a start that the user asked for: that one is not tried again. */
let reconnect: { timer?: NodeJS.Timeout; delayMs: number } | null = null

function reconnectLater(delayMs: number): void {
  clearTimeout(reconnect?.timer)
  reconnect = { delayMs, timer: setTimeout(() => { void startSession() }, delayMs).unref() }
  console.warn(`[whatsapp] next try in ${Math.round(delayMs / 60_000)} min`)
}

function stopReconnect(): void {
  clearTimeout(reconnect?.timer)
  reconnect = null
}

const router = createRouter(whatsappStore)

const BOUND_CHAT_JID = (process.env.WHATSAPP_CHAT_JID ?? '').trim() || null

// Not by message id: `message_create` fires before msg.reply() returns the id, and the bot would
// answer itself without end.
interface SentMarker { chat: string; body: string; ts: number }
const recentlySent: SentMarker[] = []
const SENT_TTL_MS = 10_000

function pruneSent(now: number): void {
  while (recentlySent.length > 0 && now - recentlySent[0].ts > SENT_TTL_MS) {
    recentlySent.shift()
  }
}

function markOurReply(chat: string, body: string): void {
  pruneSent(Date.now())
  recentlySent.push({ chat, body, ts: Date.now() })
}

function consumeOurReply(chat: string, body: string): boolean {
  const now = Date.now()
  pruneSent(now)
  const idx = recentlySent.findIndex(e => e.chat === chat && e.body === body)
  if (idx < 0) return false
  recentlySent.splice(idx, 1)
  return true
}

/** whatsapp-web.js 1.34.7: `__x_id` of the media hides the id of the message, and each media send
 * throws. Again before each send, because a navigation injects the library again. Delete it with
 * the release of wwebjs/whatsapp-web.js#201923. */
const HIDE_MEDIA_MODEL_ID = `(() => {
  const prepare = window.WWebJS.processMediaData
  if (prepare.hidesModelId) return
  const patched = async (...args) => {
    const mediaData = await prepare(...args)
    if ('__x_id' in mediaData) Object.defineProperty(mediaData, '__x_id', { enumerable: false })
    return mediaData
  }
  patched.hidesModelId = true
  window.WWebJS.processMediaData = patched
})()`

function setState(patch: Partial<WhatsAppLoginState>): void {
  state = { ...state, ...patch, updatedAt: new Date().toISOString() }
}

export function getLoginState(): WhatsAppLoginState {
  return { ...state }
}

export function isReady(): boolean {
  return state.ready
}

export function isInitialized(): boolean {
  return client !== null
}

async function renderQrAscii(qrRaw: string): Promise<string> {
  try {
    // @ts-expect-error qrcode-terminal ships no types
    const mod = await import('qrcode-terminal') as {
      default: { generate: (text: string, opts: { small: boolean }, cb: (qr: string) => void) => void }
    }
    return await new Promise<string>((resolve) => {
      mod.default.generate(qrRaw, { small: true }, (qr: string) => resolve(qr))
    })
  } catch {
    return qrRaw
  }
}

async function handleMessage(msg: Message): Promise<void> {
  if (!msg.fromMe) return

  const conversationId = msg.id.remote

  // A group: the bot must not answer there.
  if (conversationId.endsWith('@g.us')) return

  const text = msg.body ?? ''
  if (!text.trim() && !msg.hasMedia) return

  if (BOUND_CHAT_JID && conversationId !== BOUND_CHAT_JID) return

  // The first chat becomes the only one; the bot must not answer the contacts of the user.
  if (!BOUND_CHAT_JID) {
    const before = getAuthSnapshot().tofuBound
    const decision = await authorize(conversationId)
    if (decision === 'deny') return
    if (!before) {
      console.log(`[whatsapp] TOFU-bound to chat ${conversationId} (persisted to \${YACO_HOME}/channels/whatsapp/auth.json)`)
    }
  }

  if (consumeOurReply(conversationId, text)) return

  if (msg.hasMedia) {
    const replyText = 'media not supported in V1'
    markOurReply(conversationId, replyText)
    try { await msg.reply(replyText) } catch (e) { console.error('[whatsapp] media reply failed:', e) }
    return
  }

  const sendReply = async (reply: ChannelReply): Promise<void> => {
    if (reply.kind === 'text') {
      if (!reply.text) return
      // Before the await: message_create can fire before reply resolves.
      markOurReply(conversationId, reply.text)
      try {
        await msg.reply(reply.text)
      } catch (e) {
        console.error('[whatsapp] reply failed:', e)
      }
      return
    }
    try {
      const { MessageMedia } = await loadWweb()
      const media = MessageMedia.fromFilePath(reply.path)
      media.filename = reply.filename
      await client?.pupPage?.evaluate(HIDE_MEDIA_MODEL_ID)
      // The caption becomes a message of its own.
      if (reply.caption) markOurReply(conversationId, reply.caption)
      await msg.reply(media, undefined, reply.caption ? { caption: reply.caption } : undefined)
    } catch (e) {
      console.error('[whatsapp] file reply failed:', e)
      const errText = `failed to send ${reply.filename}: ${(e as Error).message}`
      markOurReply(conversationId, errText)
      try { await msg.reply(errText) } catch { /* swallow */ }
    }
  }

  const command = router.parseCommand(text)
  if (command && router.isReadOnlyCommand(command.name)) {
    const reply = await router.dispatch({ conversationId }, command)
    await sendReply(reply)
    return
  }

  await withKeyedLock(`whatsapp ${conversationId}`, () => router.handleMessage({ conversationId }, text, sendReply))
}

export function initWhatsApp(): Promise<void> {
  stopReconnect()
  return startSession()
}

function startSession(): Promise<void> {
  if (initInflight) return initInflight
  if (client && (state.phase === 'failed' || state.phase === 'disconnected')) {
    const stale = endSession()
    void releaseSession(async () => {
      try { await stale?.destroy() } catch { /* best-effort */ }
    })
  }
  if (client) return Promise.resolve()

  setState({
    phase: 'awaiting-qr',
    startedAt: new Date().toISOString(),
    qrAscii: undefined,
    qrRaw: undefined,
    error: undefined,
    ready: false,
    boundChat: BOUND_CHAT_JID ?? undefined,
    discoveryMode: false,
  })

  // A stop and a restart can have put a newer start here.
  const started: Promise<void> = startClient()
    .finally(() => { if (initInflight === started) initInflight = null })
  initInflight = started
  return started
}

async function startClient(): Promise<void> {
  const generation = stopGeneration
  const superseded = (): boolean => generation !== stopGeneration

  // First: the module is optional, and its absence is a normal phase.
  let wweb: WwebModule
  try {
    wweb = await loadWweb()
  } catch (err) {
    if (superseded()) return
    const message = (err as Error).message
    setState({ phase: 'failed', error: message, ready: false })
    const log = message === WHATSAPP_MISSING_DEPENDENCY ? console.log : console.error
    log(`[whatsapp] ${message}`)
    return
  }
  // The browser before this one can still have the profile, and a logout deletes it there.
  await teardown
  if (superseded()) return

  // No await from here to `client = wa`, or a stop could miss the client.
  const { Client, LocalAuth } = wweb

  cleanupStaleChromeSingleton()

  sweepStaleTaps()

  void ensureAuthLoaded().then(() => {
    setState({ boundChat: BOUND_CHAT_JID ?? getAuthSnapshot().tofuBound ?? undefined })
  }, (e: Error) => {
    console.error(`[whatsapp] ${e.message}`)
    setState({ error: e.message })
  })

  if (!BOUND_CHAT_JID) {
    const tofuBound = getAuthSnapshot().tofuBound
    if (tofuBound) {
      console.log(`[whatsapp] TOFU mode: previously bound to chat ${tofuBound}`)
    } else {
      console.log('[whatsapp] TOFU mode: send a message in your intended chat (e.g. "Message yourself"); first chat seen will be bound and persisted.')
    }
  } else {
    console.log(`[whatsapp] strict mode (env override): bot will only respond in chat ${BOUND_CHAT_JID}`)
  }

  const wa = new Client({
    authStrategy: new LocalAuth({ dataPath: SESSION_DIR }),
    puppeteer: {
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    },
  })
  client = wa

  // destroy() is asynchronous, so a stopped client still sends events. They must not change the
  // state.
  wa.on('qr', (qrRaw: string) => {
    if (superseded()) return
    setState({ phase: 'awaiting-qr', qrRaw, ready: false })
    void renderQrAscii(qrRaw)
      .then((ascii) => { if (!superseded()) setState({ qrAscii: ascii }) })
      .catch(() => undefined)
  })

  wa.on('authenticated', () => {
    if (superseded()) return
    setState({ phase: 'authenticating', qrAscii: undefined, qrRaw: undefined })
  })

  wa.on('auth_failure', (msg) => {
    if (superseded()) return
    setState({ phase: 'failed', error: `auth_failure: ${msg}`, ready: false })
  })

  wa.on('ready', () => {
    if (superseded()) return
    try {
      myJid = wa.info.wid._serialized
    } catch (e) {
      console.warn('[whatsapp] could not read own JID:', e)
    }
    stopReconnect()
    setState({ phase: 'ready', ready: true, qrAscii: undefined, qrRaw: undefined, error: undefined })
    console.log(`[whatsapp] client ready (jid=${myJid ?? 'unknown'})`)
  })

  wa.on('disconnected', (reason) => {
    if (superseded()) return
    setState({ phase: 'disconnected', ready: false, error: `disconnected: ${reason}` })
    myJid = null
    console.warn('[whatsapp] disconnected:', reason)
    if (ENDED_BY_USER.has(String(reason))) stopReconnect()
    else reconnectLater(RECONNECT_MIN_MS)
  })

  wa.on('message_create', (msg) => {
    if (superseded() || !myJid) return
    void handleMessage(msg)
  })

  try {
    await wa.initialize()
    if (!superseded()) return
  } catch (err) {
    if (!superseded()) {
      endSession()
      setState({ phase: 'failed', error: (err as Error).message, ready: false, qrAscii: undefined, qrRaw: undefined })
      console.error('[whatsapp] initialize failed:', err)
      if (reconnect) reconnectLater(Math.min(reconnect.delayMs * 2, RECONNECT_MAX_MS))
    }
  }
  // The browser can be up although the page did not load, or although a stop destroyed the client:
  // during the launch, the client does not have it yet.
  await releaseSession(async () => {
    try { await wa.destroy() } catch (e) { console.warn('[whatsapp] destroy failed:', e) }
  })
}

export async function logoutWhatsApp(): Promise<void> {
  stopReconnect()
  const stale = endSession()
  setState({ phase: 'idle', ready: false, qrAscii: undefined, qrRaw: undefined, error: undefined })
  await releaseSession(async () => {
    if (stale) {
      try { await stale.logout() } catch (e) {
        console.warn('[whatsapp] logout call failed:', e)
      }
      try { await stale.destroy() } catch (e) {
        console.warn('[whatsapp] destroy failed:', e)
      }
    }
    // In the release: after the browser gave the directory back, and before the next session uses
    // it.
    spawnSync('rm', ['-rf', SESSION_DIR], { stdio: 'ignore' })
  })
}

/** All shared state changes here before the caller awaits, so that a restart during the teardown
 * starts clean. */
function endSession(): Client | null {
  stopGeneration += 1
  initInflight = null
  myJid = null
  const stale = client
  client = null
  return stale
}

function releaseSession(work: () => Promise<void>): Promise<void> {
  const done = teardown.then(work, work)
  teardown = done.catch(() => undefined)
  return done
}

export async function shutdownWhatsApp(): Promise<void> {
  stopReconnect()
  const stale = endSession()
  setState({ phase: 'idle', ready: false })
  await releaseSession(async () => {
    if (stale) {
      try { await stale.destroy() } catch { /* noop */ }
    }
    await shutdownAllTaps()
  })
}
