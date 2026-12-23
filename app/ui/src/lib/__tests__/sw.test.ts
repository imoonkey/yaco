import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const source = readFileSync(new URL('../../../public/sw.js', import.meta.url), 'utf-8')

type Handler = (event: Record<string, unknown>) => void
let handlers: Record<string, Handler>
const worker = {
  addEventListener: (type: string, handler: Handler) => { handlers[type] = handler },
  skipWaiting: vi.fn(),
  registration: { showNotification: vi.fn(async () => {}) },
  clients: { matchAll: vi.fn(), openWindow: vi.fn(async () => {}) },
}

/** Run a handler to the end of what it passed to `waitUntil`. */
async function dispatch(type: string, event: object) {
  let work: Promise<unknown> | undefined
  handlers[type]({ ...event, waitUntil: (promise: Promise<unknown>) => { work = promise } })
  await work
}

const data = { project: 'my proj', session: 'worker' }

beforeEach(() => {
  vi.clearAllMocks()
  handlers = {}
  new Function('self', source)(worker)
})

describe('sw.js', () => {
  it('handles push and tap only, so it can never serve a stale app', () => {
    expect(Object.keys(handlers).sort()).toEqual(['install', 'notificationclick', 'push'])
  })

  it('shows each push, tagged with its generation', async () => {
    await dispatch('push', { data: { json: () => ({ title: 'worker · Your turn', body: 'Done.', tag: 'g1', ...data }) } })
    expect(worker.registration.showNotification).toHaveBeenCalledWith('worker · Your turn', {
      body: 'Done.', tag: 'g1', icon: '/icon-192.png', data,
    })
  })

  it('a tap moves an open page to the session, and opens no window', async () => {
    const page = { postMessage: vi.fn(), focus: vi.fn(async () => {}) }
    worker.clients.matchAll.mockResolvedValue([page])
    const close = vi.fn()
    await dispatch('notificationclick', { notification: { data, close } })
    expect(close).toHaveBeenCalled()
    expect(page.postMessage).toHaveBeenCalledWith({ type: 'open-session', ...data })
    expect(page.focus).toHaveBeenCalled()
    expect(worker.clients.openWindow).not.toHaveBeenCalled()
  })

  it('a tap with no page starts the app at the session', async () => {
    worker.clients.matchAll.mockResolvedValue([])
    await dispatch('notificationclick', { notification: { data, close: vi.fn() } })
    expect(worker.clients.openWindow).toHaveBeenCalledWith('/?project=my+proj&session=worker')
  })
})
