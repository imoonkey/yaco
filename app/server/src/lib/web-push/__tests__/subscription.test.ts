import { createECDH } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { isPushServiceEndpoint, parseSubscription } from '../subscription'

const keys = {
  p256dh: createECDH('prime256v1').generateKeys('base64url'),
  auth: Buffer.alloc(16, 9).toString('base64url'),
}
const endpoint = 'https://fcm.googleapis.com/fcm/send/abc:def'

describe('push endpoints (SSRF boundary)', () => {
  it.each([
    endpoint,
    'https://web.push.apple.com/QGuQ',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAA',
    'https://wns2-by3p.notify.windows.com/w/?token=BQ',
  ])('accepts %s', (url) => expect(isPushServiceEndpoint(url)).toBe(true))

  it.each([
    'http://fcm.googleapis.com/fcm/send/abc',
    'https://fcm.googleapis.com:8443/fcm/send/abc',
    'https://user@fcm.googleapis.com/fcm/send/abc',
    'https://:pass@fcm.googleapis.com/fcm/send/abc',
    'https://127.0.0.1/',
    'https://[::1]/',
    'https://169.254.169.254/latest/meta-data',
    'https://localhost:3001/api/sessions',
    'https://example.com/fcm.googleapis.com',
    'https://fcm.googleapis.com.example.com/x',
    'https://evilpush.apple.com/x',
    'https://fcm.googleapis.com@127.0.0.1/x',
    'file:///etc/passwd',
    'not a url',
    '',
    `${endpoint}${'a'.repeat(2048)}`,
  ])('refuses %s', (url) => expect(isPushServiceEndpoint(url)).toBe(false))
})

describe('parseSubscription', () => {
  it('keeps the endpoint and the keys, and nothing else', () => {
    expect(parseSubscription({ endpoint, keys, expirationTime: null, extra: 1 })).toEqual({ endpoint, keys })
  })

  it.each([
    [null], ['text'], [{}], [{ endpoint }], [{ endpoint, keys: null }],
    [{ endpoint: 'https://127.0.0.1/', keys }],
    [{ endpoint, keys: { ...keys, auth: 'AAAA' } }],
    [{ endpoint, keys: { ...keys, p256dh: Buffer.alloc(65, 7).toString('base64url') } }],
    [{ endpoint, keys: { ...keys, p256dh: 42 } }],
    // The right size and prefix, but not on the curve: no message could be encrypted.
    [{ endpoint, keys: { ...keys, p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString('base64url') } }],
    [{ endpoint, keys: { ...keys, auth: `${keys.auth}==` } }],
  ])('refuses %j', (body) => expect(parseSubscription(body)).toBeNull())
})
