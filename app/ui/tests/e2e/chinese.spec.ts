import type { Terminal } from '@xterm/xterm'
import { writeFileSync } from 'node:fs'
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

    for (const theme of ['light', 'dark'] as const) {
      test(`the gap between Chinese and English is not in the text (${theme})`, async ({ page, context }) => {
        await context.grantPermissions(['clipboard-read', 'clipboard-write'])
        await page.addInitScript(value => localStorage.setItem('yaco-theme', value), theme)
        const answer = '请求在client端重试3次，看`src/用户a.ts`文件。'
        const plain = answer.replaceAll('`', '')
        writeFileSync(`${fixture.path}/README.md`, `${answer}\n\n\`\`\`\n中文abc\n\`\`\`\n`)
        const session = new FakeSession(fixture, 'claude')
        try {
          session.write('user', '在iPhone上打不开README')
          session.write('assistant', `${answer}\n\n打开\`README.md\`文件`)
          await openChat(page, fixture, session, device)
          expect(await page.evaluate(() => document.documentElement.dataset.theme ?? 'light')).toBe(theme)
          const chat = page.getByTestId('chat-view')
          await expect(chat.locator('.chat-markdown')).toBeVisible()

          expect(await gap(page, '.chat-bubble')).toBeGreaterThan(2)
          expect(await gap(page, '.chat-markdown p')).toBeGreaterThan(2)
          expect(await gap(page, '.chat-markdown code')).toBe(0)
          expect(await chat.getByRole('textbox', { name: 'Message' }).evaluate(el => getComputedStyle(el).getPropertyValue('text-autospace'))).toBe('no-autospace')
          expect(await copied(page, '.chat-bubble')).toBe('在iPhone上打不开README')
          expect(await copied(page, '.chat-markdown p')).toBe(plain)

          await chat.locator('.chat-path', { hasText: 'README.md' }).click()
          await page.getByRole('button', { name: 'Preview', exact: true }).click()
          const preview = '.markdown-preview:not(.chat-markdown)'
          await expect(page.locator(`${preview} p`)).toHaveText(plain)
          expect(await gap(page, `${preview} p`)).toBeGreaterThan(2)
          expect(await gap(page, `${preview} pre code`)).toBe(0)
          expect(await copied(page, `${preview} p`)).toBe(plain)
        } finally {
          session.dispose()
        }
      })
    }
  })
}

/** How much wider the text is than with no gap, as a browser that does not know it shows it. */
function gap(page: Page, selector: string): Promise<number> {
  return page.locator(selector).first().evaluate((el) => {
    const width = () => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return [...range.getClientRects()].reduce((sum, rect) => sum + rect.width, 0)
    }
    const shown = width()
    const style = document.head.appendChild(document.createElement('style'))
    style.textContent = '* { text-autospace: no-autospace !important }'
    const without = width()
    style.remove()
    return Math.round((shown - without) * 10) / 10
  })
}

async function copied(page: Page, selector: string): Promise<string> {
  await page.locator(selector).first().evaluate(el => getSelection()!.selectAllChildren(el))
  await page.evaluate(() => navigator.clipboard.writeText('nothing copied'))
  await page.keyboard.press('ControlOrMeta+c')
  return page.evaluate(() => navigator.clipboard.readText())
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

    const terminal = page.locator('.yaco-terminal-xterm')
    const linkPlace = () => terminal.evaluate(element => {
      const { terminal } = element as HTMLElement & { terminal: Terminal }
      const { x, y, width, height } = element.querySelector('.xterm-screen')!.getBoundingClientRect()
      for (let row = terminal.rows - 1; row >= 0; row--) {
        // "看 " before the address is three cells wide.
        if (terminal.buffer.active.getLine(row)?.translateToString().includes('a.test')) return { x: x + 5 * width / terminal.cols, y: y + (row + 0.5) * height / terminal.rows }
      }
      throw new Error('no link on the screen')
    })
    // The layer that WebGL has for the line below a link: the first cell and the number of cells with a line.
    const underlined = () => terminal.evaluate(element => {
      const { terminal } = element as HTMLElement & { terminal: Terminal }
      const layer = element.querySelector<HTMLCanvasElement>('canvas.xterm-link-layer')!
      const { data } = layer.getContext('2d')!.getImageData(0, 0, layer.width, layer.height)
      const cells = new Set<number>()
      for (let i = 3; i < data.length; i += 4) if (data[i]) cells.add(Math.floor((i >> 2) % layer.width * terminal.cols / layer.width))
      return [Math.min(...cells), cells.size]
    })
    // The terminal draws the row again after the output, and a mark needs a move after that.
    await expect.poll(async () => {
      const link = await linkPlace()
      await page.mouse.move(link.x, link.y - 60)
      await page.mouse.move(link.x, link.y, { steps: 3 })
      return underlined()
    }).toEqual(['看 '.length + 1, 'https://a.test/b'.length])
  } finally {
    await request.post(`/api/sessions/${encodeURIComponent(name)}/close`)
  }
})
