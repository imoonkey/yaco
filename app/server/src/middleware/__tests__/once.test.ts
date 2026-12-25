import { Hono } from 'hono'
import { beforeEach, expect, it, vi } from 'vitest'
import { once, requestRoutes } from '../once'

const work = vi.fn<() => Promise<{ status: 200 | 409; body: object }>>()
const app = new Hono()
app.use('*', once)
app.route('/requests', requestRoutes)
app.post('/send', async (c) => {
  const { status, body } = await work()
  return c.json(body, status)
})

let n = 0
let id: string
const send = () => app.request('/send', { method: 'POST', headers: { 'X-Request-Id': id } })
const ask = async () => (await app.request(`/requests/${id}`, { method: 'DELETE' })).json()

beforeEach(() => {
  id = `id-${n++}`
  work.mockReset().mockResolvedValue({ status: 200, body: { ok: 1 } })
})

it('does a write once that comes twice, also while the first one is at work', async () => {
  let finish = () => {}
  work.mockReturnValue(new Promise((resolve) => { finish = () => resolve({ status: 409, body: { error: 'busy' } }) }))
  const copies = [send(), send()]
  await vi.waitFor(() => expect(work).toHaveBeenCalled())
  finish()
  for (const answer of [...await Promise.all(copies), await send()]) {
    expect(answer.status).toBe(409)
    expect(await answer.json()).toEqual({ error: 'busy' })
  }
  expect(work).toHaveBeenCalledTimes(1)
})

it('does each write without an id', async () => {
  await app.request('/send', { method: 'POST' })
  await app.request('/send', { method: 'POST' })
  expect(work).toHaveBeenCalledTimes(2)
})

it('tells the answer of a write that arrived, each time', async () => {
  await send()
  expect(await ask()).toEqual({ answer: { status: 200, body: { ok: 1 } } })
  expect(await ask()).toEqual({ answer: { status: 200, body: { ok: 1 } } })
})

it('refuses a write that comes after the page asked for it', async () => {
  expect(await ask()).toEqual({ upMs: expect.any(Number) })
  expect((await send()).status).toBe(409)
  expect(work).not.toHaveBeenCalled()
  expect(await ask()).toEqual({ upMs: expect.any(Number) })
})
