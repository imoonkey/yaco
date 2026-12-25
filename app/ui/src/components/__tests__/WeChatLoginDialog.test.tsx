// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ChannelsHeaderButton } from '../WeChatLoginDialog'

let status: { enabled: boolean; loggedIn: boolean; login: { phase: string } }
let refusal: string | null
const posts: string[] = []
const polls = () => vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/whatsapp/status').length
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

beforeEach(async () => {
  vi.useFakeTimers()
  status = { enabled: false, loggedIn: false, login: { phase: 'idle' } }
  refusal = null
  posts.length = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init) {
      posts.push(`${url} ${init.body ?? ''}`.trim())
      if (refusal) return { ok: false, status: 500, json: async () => ({ error: refusal }) }
    }
    return { ok: true, json: async () => ({ ...status, initialized: true, auth: { mode: 'tofu', whitelist: [], tofuBound: null } }) }
  }))
  render(<ChannelsHeaderButton />)
  fireEvent.click(screen.getByLabelText('Messaging channels'))
  fireEvent.click(screen.getByText('WhatsApp'))
  await settle()
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })

it('says why the server does not turn a channel on, and can try again', async () => {
  refusal = 'no space on the disk'
  fireEvent.click(button('Turn on WhatsApp'))
  expect(button('Turning on…').disabled).toBe(true)
  await settle()
  expect(posts).toEqual(['/api/whatsapp/enabled {"enabled":true}'])
  expect(screen.getByText('no space on the disk')).toBeTruthy()
  expect(button('Turn on WhatsApp').disabled).toBe(false)
})

it('shows the new state at once after each action', async () => {
  status = { enabled: true, loggedIn: true, login: { phase: 'idle' } }
  fireEvent.click(button('Turn on WhatsApp'))
  await settle()
  expect(screen.getByText('✓ Logged in')).toBeTruthy()
  fireEvent.click(button('Re-scan'))
  await settle()
  status = { ...status, loggedIn: false }
  fireEvent.click(button('Unlink'))
  await settle()
  expect(button('Start QR login')).toBeTruthy()
  status = { ...status, enabled: false }
  fireEvent.click(button('Turn off'))
  await settle()
  expect(button('Turn on WhatsApp')).toBeTruthy()
  expect(posts.slice(1)).toEqual(['/api/whatsapp/login', '/api/whatsapp/logout', '/api/whatsapp/enabled {"enabled":false}'])
})

it('asks more often while a login goes on or the server does not answer, and not after a close', async () => {
  let before = polls()
  await settle(4999)
  expect(polls()).toBe(before)
  status = { enabled: true, loggedIn: false, login: { phase: 'awaiting-qr' } }
  await settle(1)
  expect(polls()).toBe(++before)
  vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'))
  await settle(1500)
  expect(polls()).toBe(++before)
  expect(screen.getByText('offline')).toBeTruthy()
  await settle(1500)
  expect(polls()).toBe(++before)
  expect(screen.queryByText('offline')).toBeNull()
  cleanup()
  await settle(10_000)
  expect(polls()).toBe(before)
})

it('asks no more after a close during a question', async () => {
  let answer = (_: unknown) => {}
  vi.mocked(fetch).mockReturnValueOnce(new Promise(resolve => { answer = resolve }) as never)
  await settle(5000)
  const before = polls()
  cleanup()
  answer({ json: async () => status })
  await settle(10_000)
  expect(polls()).toBe(before)
})
