// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15'
const KEY_BYTES = new Uint8Array([4, 251, 255, 1])
const KEY = 'BPv_AQ' // KEY_BYTES in base64url

let calls: { url: string; body?: unknown }[]
let subscription: { endpoint: string; options: { applicationServerKey: ArrayBuffer }; unsubscribe: ReturnType<typeof vi.fn> } | null
let subscribe: ReturnType<typeof vi.fn>
let register: ReturnType<typeof vi.fn>
let permission: NotificationPermission
let answer: NotificationPermission

const makeSubscription = (key = KEY_BYTES, endpoint = 'https://push/1') => ({
  endpoint,
  options: { applicationServerKey: key.buffer as ArrayBuffer },
  unsubscribe: vi.fn(async () => { subscription = null; return true }),
  toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }),
})

function install({ standalone = false, userAgent = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140', maxTouchPoints = 0 } = {}) {
  subscribe = vi.fn(async () => (subscription ??= makeSubscription()))
  const registration = { pushManager: { getSubscription: async () => subscription, subscribe } }
  register = vi.fn(async () => registration)
  vi.stubGlobal('navigator', {
    userAgent, maxTouchPoints,
    serviceWorker: { register, ready: Promise.resolve(registration), getRegistration: async () => registration },
  })
  vi.stubGlobal('PushManager', class {})
  vi.stubGlobal('Notification', { get permission() { return permission }, requestPermission: vi.fn(async () => (permission = answer)) })
  vi.stubGlobal('matchMedia', () => ({ matches: standalone }))
}

async function load() {
  vi.resetModules()
  return import('../webPush')
}

beforeEach(() => {
  calls = []
  subscription = null
  permission = 'granted'
  answer = 'granted'
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    return { ok: true, json: async () => ({ publicKey: KEY }) }
  }))
  install()
})
afterEach(() => vi.unstubAllGlobals())

describe('syncPush', () => {
  it('is on, and gives the server the subscription again', async () => {
    subscription = makeSubscription()
    expect(await (await load()).syncPush()).toBe('on')
    expect(calls.at(-1)).toEqual({ url: '/api/push/subscribe', body: { endpoint: 'https://push/1', keys: { p256dh: 'p', auth: 'a' } } })
  })

  it('is off without a subscription, and with one for another server key', async () => {
    const { syncPush } = await load()
    expect(await syncPush()).toBe('off')
    subscription = makeSubscription(new Uint8Array([4, 1]))
    expect(await syncPush()).toBe('off')
    expect(calls.some((c) => c.url.endsWith('/subscribe'))).toBe(false)
  })

  it('is unknown, not off, when the server does not answer', async () => {
    subscription = makeSubscription()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    expect(await (await load()).syncPush()).toBe('unknown')
  })

  it('is denied when the user blocked notifications', async () => {
    permission = 'denied'
    expect(await (await load()).syncPush()).toBe('denied')
  })

  it('is unsupported without a service worker (no HTTPS)', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Chrome', maxTouchPoints: 0 })
    expect(await (await load()).syncPush()).toBe('unsupported')
  })

  it.each([
    ['iPhone', IPHONE, 5],
    ['iPad', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5],
  ])('asks for the Home Screen on an %s in the browser, and not in the installed app', async (_name, userAgent, maxTouchPoints) => {
    install({ userAgent, maxTouchPoints })
    expect(await (await load()).syncPush()).toBe('needs-install')
    install({ userAgent, maxTouchPoints, standalone: true })
    expect(await (await load()).syncPush()).toBe('off')
  })

  it('does not take a Mac for an iPad', async () => {
    install({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' })
    expect(await (await load()).syncPush()).toBe('off')
  })
})

describe('enablePush and disablePush', () => {
  it('asks for permission before any other work, then subscribes and tells the server', async () => {
    permission = 'default'
    const { enablePush } = await load()
    const enabling = enablePush()
    expect(Notification.requestPermission).toHaveBeenCalled() // still in the tap
    expect(calls).toEqual([])
    expect(await enabling).toBe('on')
    expect(register).toHaveBeenCalledWith('/sw.js')
    expect(subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: KEY })
    expect(calls.map((c) => c.url)).toEqual(['/api/push/key', '/api/push/subscribe'])
  })

  it('stops when the user refuses', async () => {
    permission = 'default'
    answer = 'denied'
    expect(await (await load()).enablePush()).toBe('denied')
    expect(calls).toEqual([])
  })

  it('replaces a subscription for another server key', async () => {
    const old = (subscription = makeSubscription(new Uint8Array([4, 1]), 'https://push/old'))
    expect(await (await load()).enablePush()).toBe('on')
    expect(old.unsubscribe).toHaveBeenCalled()
    expect(calls.at(-1)?.body).toMatchObject({ endpoint: 'https://push/1' })
  })

  it('turns off here and on the server', async () => {
    const old = (subscription = makeSubscription())
    expect(await (await load()).disablePush()).toBe('off')
    expect(old.unsubscribe).toHaveBeenCalled()
    expect(calls).toEqual([{ url: '/api/push/unsubscribe', body: { endpoint: 'https://push/1' } }])
  })
})

describe('reportShown', () => {
  it('names the subscription of this device', async () => {
    subscription = makeSubscription()
    const { reportShown } = await load()
    reportShown([])
    reportShown(['a', 'b'])
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]).toEqual({ url: '/api/push/shown', body: { endpoint: 'https://push/1', generations: ['a', 'b'] } })
  })

  it('sends nothing when push is off on this device', async () => {
    const { reportShown } = await load()
    reportShown(['a'])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls).toEqual([])
  })
})
