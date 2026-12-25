/** The full send path against a local push endpoint. The receiving side is written
 *  here from RFC 8188/8291/8292 with node:crypto, so it does not share a mistake
 *  with the library that encrypts. */

import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { PUSH_DELAY_MS, PushQueue } from '../queue'
import type { PushItem } from '../send'

const home = await mkdtemp(join(tmpdir(), 'web-push-deliver-'))
vi.stubEnv('YACO_HOME', home)
const { deliverPush, pushStore } = await import('../index')

interface Received { path: string; headers: IncomingHttpHeaders; body: Buffer }
const received: Received[] = []
let server: Server
let origin: string

beforeAll(async () => {
  // The path names the answer: /410/phone gets a 410, /500-201/phone a 500 and then a 201.
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    received.push({ path: req.url!, headers: req.headers, body: Buffer.concat(chunks) })
    const answers = req.url!.split('/')[1].split('-').map(Number)
    const status = answers[Math.min(received.filter((r) => r.path === req.url).length, answers.length) - 1]
    res.writeHead(status, status === 307 ? { location: `${origin}/201/redirected` } : {}).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(async () => {
  received.length = 0
  for (const s of await pushStore.subscriptions()) await pushStore.remove(s.endpoint)
  vi.restoreAllMocks()
})
afterAll(async () => {
  server.close()
  vi.unstubAllEnvs()
  await rm(home, { recursive: true, force: true })
})

async function subscribe(path: string) {
  const ecdh = createECDH('prime256v1')
  const publicKey = ecdh.generateKeys()
  const auth = randomBytes(16)
  const endpoint = `${origin}${path}`
  await pushStore.add({ endpoint, keys: { p256dh: publicKey.toString('base64url'), auth: auth.toString('base64url') } })
  const decrypt = (body: Buffer) => {
    const salt = body.subarray(0, 16)
    const keyEnd = 21 + body[20]
    const senderKey = body.subarray(21, keyEnd)
    const info = Buffer.concat([Buffer.from('WebPush: info\0'), publicKey, senderKey])
    const ikm = Buffer.from(hkdfSync('sha256', ecdh.computeSecret(senderKey), auth, info, 32))
    const key = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16))
    const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12))
    const decipher = createDecipheriv('aes-128-gcm', key, nonce).setAuthTag(body.subarray(-16))
    const plain = Buffer.concat([decipher.update(body.subarray(keyEnd, -16)), decipher.final()])
    return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString())
  }
  return { endpoint, decrypt }
}

const item: PushItem = {
  generation: 'session_blocked:proj::worker:t1',
  type: 'session_blocked',
  tier: 'action',
  group: 'needs-you',
  subject: { kind: 'session', project: 'proj', sessionName: 'worker' },
  title: 'Needs approval',
  message: `Bash: ls\n${'é'.repeat(400)}`,
  tsMs: 1,
  count: 1,
  interrupt: true,
}

describe('deliverPush', () => {
  it('sends an encrypted message with the name, one short line and the routing ids', async () => {
    const phone = await subscribe('/201/phone')
    await deliverPush(item, new Set())
    expect(received).toHaveLength(1)
    const message = phone.decrypt(received[0].body)
    expect(message).toEqual({
      title: 'worker · proj',
      body: expect.stringMatching(/^Needs approval: Bash: ls é+…$/),
      tag: item.generation,
      project: 'proj',
      session: 'worker',
    })
    expect([...message.body]).toHaveLength(120)
    expect(received[0].headers).toMatchObject({ 'content-encoding': 'aes128gcm', urgency: 'high', ttl: '14400' })
  })

  it('gives each session its own topic, and the same one for all its generations', async () => {
    await subscribe('/201/phone')
    const other = (project: string, sessionName: string) => ({ ...item, subject: { kind: 'session' as const, project, sessionName } })
    for (const i of [item, { ...item, generation: 'later' }, other('proj', 'two'), other('proj2', 'worker')]) await deliverPush(i, new Set())
    const topics = received.map((r) => r.headers.topic)
    expect(topics[0]).toMatch(/^[\w-]{32}$/)
    expect(topics[1]).toBe(topics[0])
    expect(new Set(topics).size).toBe(3)
  })

  it('from the snapshot to the wire: only the device that did not report gets the push', async () => {
    const laptop = await subscribe('/201/laptop')
    await subscribe('/201/phone')
    const snapshot = { needsYou: [item], ready: [], recent: [], badgesByProject: {}, badgesBySession: {}, global: { count: 1, color: null }, hidden: [], withParent: [] }
    const queue = new PushQueue(async () => snapshot, deliverPush)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      queue.onSnapshot(snapshot)
      queue.markShown(laptop.endpoint, [item.generation])
      vi.advanceTimersByTime(PUSH_DELAY_MS)
    } finally {
      vi.useRealTimers()
    }
    await vi.waitFor(() => expect(received).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(received.map((r) => r.path)).toEqual(['/201/phone'])
  })

  it('signs with the kept key and a neutral contact', async () => {
    await subscribe('/201/phone')
    await deliverPush(item, new Set())
    const [, token, k] = received[0].headers.authorization!.match(/^vapid t=([^,]+), ?k=(.+)$/)!
    const { publicKey } = await pushStore.vapidKeys()
    expect(k).toBe(publicKey)
    const [head, claims, signature] = token.split('.')
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toMatchObject({ aud: origin, sub: 'mailto:push@example.com' })
    const point = Buffer.from(publicKey, 'base64url')
    const key = createPublicKey({
      format: 'jwk',
      key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') },
    })
    expect(verify('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))).toBe(true)
  })

  it('skips a device that has shown the item', async () => {
    const laptop = await subscribe('/201/laptop')
    await subscribe('/201/phone')
    await deliverPush(item, new Set([laptop.endpoint]))
    expect(received.map((r) => r.path)).toEqual(['/201/phone'])
  })

  it('removes a subscription on 404 and 410, and keeps it on other errors', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const path of ['/404/a', '/410/b', '/500/c', '/201/d']) await subscribe(path)
    await deliverPush(item, new Set())
    expect((await pushStore.subscriptions()).map((s) => new URL(s.endpoint).pathname)).toEqual(['/500/c', '/201/d'])
    expect(warn.mock.calls).toEqual([['[web-push] the push service answered 500']])
  })

  it('follows no redirect, and logs no endpoint', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await subscribe('/307/a')
    await pushStore.add({ ...(await pushStore.subscriptions())[0], endpoint: 'http://127.0.0.1:1/secret' })
    await deliverPush(item, new Set())
    expect(received.map((r) => r.path)).toEqual(['/307/a', '/307/a'])
    expect(await pushStore.subscriptions()).toHaveLength(2)
    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn.mock.calls.flat().join()).not.toMatch(/127\.0\.0\.1|secret/)
  })

  it('tries one more time when the push service did not take the message', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const path of ['/500-201/a', '/429-201/b', '/500/c', '/400/d']) await subscribe(path)
    await deliverPush(item, new Set())
    const count = (path: string) => received.filter((r) => r.path === path).length
    expect(['/500-201/a', '/429-201/b', '/500/c', '/400/d'].map(count)).toEqual([2, 2, 2, 1])
    expect(warn.mock.calls.flat().sort()).toEqual([
      '[web-push] the push service answered 400', '[web-push] the push service answered 500',
    ])
  })

  it('the second try does not replace a newer message of the session, or repeat what the device has shown', async () => {
    const laptop = await subscribe('/503-201/laptop')
    const phone = await subscribe('/503-201/phone')
    const shownOn = new Set<string>()
    const first = deliverPush(item, shownOn)
    await vi.waitFor(() => expect(received).toHaveLength(2))
    shownOn.add(laptop.endpoint)
    await deliverPush({ ...item, generation: 'newer' }, new Set([laptop.endpoint]))
    await first
    const tags = received.filter((r) => r.path === '/503-201/phone').map((r) => phone.decrypt(r.body).tag)
    expect(tags).toEqual([item.generation, 'newer'])
    expect(received).toHaveLength(3)
  })
})
