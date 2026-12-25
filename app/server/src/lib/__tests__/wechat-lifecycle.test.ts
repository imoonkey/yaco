import { afterEach, expect, it, vi } from 'vitest'

const { ends } = vi.hoisted(() => ({ ends: [] as (() => void)[] }))
vi.mock('weixin-agent-sdk', () => ({
  isLoggedIn: () => true,
  start: () => ({ wait: () => new Promise<void>((resolve) => ends.push(resolve)) }),
}))
vi.mock('../wechat/agent', () => ({ wechatAgent: {} }))
vi.mock('../channels/pty-tap', () => ({ sweepStaleTaps: vi.fn(), shutdownAllTaps: vi.fn(async () => {}) }))

const { initWeChat, isInitialized, shutdownWeChat } = await import('../wechat/index')
afterEach(shutdownWeChat)

it('a monitor that ends late does not make the server forget the next one', async () => {
  await initWeChat()
  shutdownWeChat()
  await initWeChat()
  ends[0]!()
  await new Promise((resolve) => setImmediate(resolve))
  expect(isInitialized()).toBe(true)
  await initWeChat()
  expect(ends).toHaveLength(2)
})
