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
  expect(work, 'the browser can stop a worker that did not call waitUntil').toBeInstanceOf(Promise)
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
    const api = { url: 'http://h/api/projects', postMessage: vi.fn(), focus: vi.fn() }
    const page = { url: 'http://h/?panelTree=1', postMessage: vi.fn(), focus: vi.fn(async () => {}) }
    worker.clients.matchAll.mockResolvedValue([api, page])
    const close = vi.fn()
    await dispatch('notificationclick', { notification: { data, close } })
    expect(close).toHaveBeenCalled()
    expect(page.postMessage).toHaveBeenCalledWith({ type: 'open-session', ...data })
    expect(page.focus).toHaveBeenCalled()
    expect(api.postMessage).not.toHaveBeenCalled()
    expect(worker.clients.openWindow).not.toHaveBeenCalled()
  })

  it('keeps the worker alive until the notification is on the screen', async () => {
    let finish = () => {}
    worker.registration.showNotification.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve }))
    let done = false
    const dispatched = dispatch('push', { data: { json: () => ({ title: 't' }) } }).then(() => { done = true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(done).toBe(false)
    finish()
    await dispatched
  })

  it('a page that closed in the meantime does not swallow the tap', async () => {
    worker.clients.matchAll.mockResolvedValue([{ url: 'http://h/', postMessage: vi.fn(), focus: async () => { throw new Error('gone') } }])
    await dispatch('notificationclick', { notification: { data, close: vi.fn() } })
    expect(worker.clients.openWindow).toHaveBeenCalledWith('/?project=my+proj&session=worker')
  })

  it('a tap with no page starts the app at the session', async () => {
    worker.clients.matchAll.mockResolvedValue([])
    await dispatch('notificationclick', { notification: { data, close: vi.fn() } })
    expect(worker.clients.openWindow).toHaveBeenCalledWith('/?project=my+proj&session=worker')
  })
})
