import { createECDH } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

const home = await mkdtemp(join(tmpdir(), 'push-routes-'))
vi.stubEnv('YACO_HOME', home)
const { pushRoutes } = await import('../push')
const { pushStore } = await import('../../lib/web-push')
const { pushQueue } = await import('../../lib/attention-runtime')

afterAll(async () => {
  vi.unstubAllEnvs()
  await rm(home, { recursive: true, force: true })
})

const subscription = {
  endpoint: 'https://web.push.apple.com/QGuQ',
  keys: {
    p256dh: createECDH('prime256v1').generateKeys('base64url'),
    auth: Buffer.alloc(16, 9).toString('base64url'),
  },
}

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  pushRoutes.request(path, { method: 'POST', body: JSON.stringify(body), headers })

describe('push routes', () => {
  it('gives the same public key each time, and never the private key', async () => {
    const first = await (await pushRoutes.request('/key')).json()
    expect(first).toEqual({ publicKey: (await pushStore.vapidKeys()).publicKey })
    expect(await (await pushRoutes.request('/key')).json()).toEqual(first)
  })

  it('subscribes and unsubscribes a device', async () => {
    expect((await post('/subscribe', subscription, { origin: 'http://localhost:3001' })).status).toBe(204)
    expect(await pushStore.subscriptions()).toEqual([subscription])
    expect((await post('/unsubscribe', { endpoint: subscription.endpoint })).status).toBe(204)
    expect(await pushStore.subscriptions()).toEqual([])
  })

  it('refuses an endpoint that is not a push service', async () => {
    expect((await post('/subscribe', { ...subscription, endpoint: 'https://192.168.1.1/' })).status).toBe(400)
    expect((await pushRoutes.request('/subscribe', { method: 'POST', body: '{' })).status).toBe(400)
    expect(await pushStore.subscriptions()).toEqual([])
  })

  it('refuses a foreign origin, also with a body that needs no CORS preflight', async () => {
    for (const origin of ['https://evil.example', 'null']) {
      const res = await post('/subscribe', subscription, { origin, 'content-type': 'text/plain' })
      expect(res.status).toBe(403)
    }
    expect(await pushStore.subscriptions()).toEqual([])
  })

  it('passes a report to the queue', async () => {
    const spy = vi.spyOn(pushQueue, 'markShown')
    expect((await post('/shown', { endpoint: 'e', generations: ['g'] })).status).toBe(204)
    expect(spy).toHaveBeenCalledWith('e', ['g'])
    expect((await post('/shown', { endpoint: 'e', generations: [1] })).status).toBe(400)

    const seen = vi.spyOn(pushQueue, 'markSeen')
    expect((await post('/seen', { generations: ['g'] })).status).toBe(204)
    expect(seen).toHaveBeenCalledWith(['g'])
    expect((await post('/seen', {})).status).toBe(400)
  })
})
