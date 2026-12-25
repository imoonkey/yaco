import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { DEVICES, FakeSession, openChat } from './helpers/chat'
import { activityPanel, createFixtureProject, runTag, selectProject, waitForAppReady, type FixtureProject } from './helpers/workspace'

// Chinese text through the page, with the composition events of a real input method.

let fixture: FixtureProject
test.beforeEach(async ({ request }) => { fixture = await createFixtureProject(request) })
test.afterEach(async () => { await fixture.dispose() })

/** Pinyin, an Enter that belongs to the input method, and then the words. */
async function compose(page: Page, pinyin: string, words: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  for (let end = 1; end <= pinyin.length; end++) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Process', windowsVirtualKeyCode: 229 })
    await cdp.send('Input.imeSetComposition', { text: pinyin.slice(0, end), selectionStart: end, selectionEnd: end })
  }
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', windowsVirtualKeyCode: 229 })
  await cdp.send('Input.insertText', { text: words })
  await cdp.detach()
}

for (const device of ['phone', 'desktop'] as const) {
  test.describe(device, () => {
    test.use(DEVICES[device])

    test('a composition stays in the draft until it is sent', async ({ page }) => {
      const session = new FakeSession(fixture, 'claude')
      try {
        await openChat(page, fixture, session, device)
        const composer = page.getByTestId('chat-view').getByRole('textbox', { name: 'Message' })
        await composer.click()
        await compose(page, 'nihao', '你好')
        await compose(page, 'shijie', '，世界。')
        await expect(composer).toHaveValue('你好，世界。')
        await page.getByRole('button', { name: 'Send', exact: true }).click()
        await expect(page.locator('.chat-bubble')).toHaveText('你好，世界。')
      } finally {
        session.dispose()
      }
    })
  })
}

async function openShell(page: Page, request: APIRequestContext): Promise<{ name: string; text: () => Promise<string> }> {
  const res = await request.post('/api/sessions/start', { data: { provider: 'shell', cwd: fixture.path, name: `zh-${runTag()}` } })
  const { name } = (await res.json()) as { name: string }
  await page.goto('/')
  await waitForAppReady(page)
  await selectProject(page, fixture.name)
  await activityPanel(page).getByText(name, { exact: true }).first().click()
  await expect(page.locator('.xterm').first()).toBeVisible({ timeout: 15_000 })
  const text = async () => ((await (await request.get(`/api/sessions/${encodeURIComponent(name)}/text`)).json()) as { text?: string }).text ?? ''
  return { name, text }
}

test('the terminal takes a composition one time, and an address ends before a Chinese mark', async ({ page, request }) => {
  const { name, text } = await openShell(page, request)
  try {
    await page.locator('.xterm').first().click()
    await page.keyboard.type('clear; cat\n')
    await compose(page, 'kan', '看 https://a.test/b，然后（测试）。')
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await text()).match(/^看 https:\/\/a\.test\/b，然后（测试）。$/gm)?.length).toBe(2)

    const row = page.locator('.xterm-rows > div').filter({ hasText: 'a.test' }).last()
    const linkPlace = () => row.evaluate(el => {
      const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      while (texts.nextNode()) {
        const at = texts.currentNode.textContent!.indexOf('https')
        if (at === -1) continue
        const range = document.createRange()
        range.setStart(texts.currentNode, at)
        range.setEnd(texts.currentNode, at + 5)
        const { x, y, width, height } = range.getBoundingClientRect()
        return { x: x + width / 2, y: y + height / 2 }
      }
      throw new Error('no link in the row')
    })
    const underlined = () => row.locator('span').evaluateAll(spans => spans.filter(s => getComputedStyle(s).textDecorationLine === 'underline').map(s => s.textContent).join(''))
    // The terminal draws the row again after the output, and a mark needs a move after that.
    await expect.poll(async () => {
      const link = await linkPlace()
      await page.mouse.move(link.x, link.y - 60)
      await page.mouse.move(link.x, link.y, { steps: 3 })
      return underlined()
    }).toBe('https://a.test/b')
  } finally {
    await request.post(`/api/sessions/${encodeURIComponent(name)}/close`)
  }
})
