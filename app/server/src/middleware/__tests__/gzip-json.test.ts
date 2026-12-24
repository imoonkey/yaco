import { gunzipSync } from 'node:zlib'
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { gzipJson } from '../gzip-json'

const large = { text: 'word '.repeat(1000) }
const app = new Hono()
app.use('*', gzipJson)
app.get('/large', c => c.json(large, 409, { Vary: 'Origin' }))
app.get('/small', c => c.json({ ok: true }))
app.get('/ndjson', c => c.body(JSON.stringify(large), 200, { 'Content-Type': 'application/x-ndjson' }))
app.get('/events', c => c.body(JSON.stringify(large), 200, { 'Content-Type': 'text/event-stream' }))

const get = (path: string, encoding = 'gzip, deflate, br') =>
  app.request(path, { headers: { 'Accept-Encoding': encoding } })

describe('gzipJson', () => {
  it('compresses a large JSON answer and keeps its status and headers', async () => {
    const res = await get('/large')
    expect(res.status).toBe(409)
    expect(res.headers.get('Content-Encoding')).toBe('gzip')
    expect(res.headers.get('Content-Type')).toMatch(/^application\/json/)
    expect(res.headers.get('Vary')).toBe('Origin, Accept-Encoding')
    const body = Buffer.from(await res.arrayBuffer())
    expect(body.length).toBeLessThan(500)
    expect(JSON.parse(gunzipSync(body).toString())).toEqual(large)
  })

  it.each([
    ['/large', 'identity'],
    ['/small', 'gzip'],
    ['/ndjson', 'gzip'],
    ['/events', 'gzip'],
  ])('leaves %s with Accept-Encoding %s as it is', async (path, encoding) => {
    const res = await get(path, encoding)
    expect(res.headers.get('Content-Encoding')).toBeNull()
    expect(await res.json()).toEqual(path === '/small' ? { ok: true } : large)
  })
})
