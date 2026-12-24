import { existsSync } from 'node:fs'
import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { FakeSession } from './helpers/chat'
import { activityPanel, createFixtureProject, selectProject, waitForAppReady, type FixtureProject } from './helpers/workspace'

// A reply of Claude on the screen while it is written, from the hook that `yaco install`
// sets to the pixels, and the change to its log record.

const chat = (page: Page) => page.getByTestId('chat-view')
const preview = (page: Page) => page.getByTestId('chat-preview')

interface Frame { counts: number[]; above: number; preview: boolean; bottom: number }

/** Look at each frame from now on: how often each of `words` is on the screen, and where the
 *  row right before the reply is. */
async function watchFrames(page: Page, words: string[]): Promise<() => Promise<Frame[]>> {
  await page.evaluate((words) => {
    const frames: Frame[] = []
    const win = window as unknown as { frames: Frame[]; watching: boolean }
    Object.assign(win, { frames, watching: true })
    /** The row before the last preview, also when that is gone. */
    let above: Element | null = null
    const look = () => {
      const scroller = document.querySelector('[data-testid="chat-scroller"]')!
      const preview = scroller.querySelector('[data-testid="chat-preview"]')
      if (preview) above = preview.previousElementSibling
      const text = (scroller as HTMLElement).innerText // Only what is drawn.
      frames.push({
        counts: words.map(word => text.split(word).length - 1),
        above: above?.getBoundingClientRect().top ?? 0,
        preview: !!preview,
        bottom: [...scroller.querySelectorAll('.chat-block')].at(-1)!.getBoundingClientRect().bottom,
      })
      if (win.watching) requestAnimationFrame(look)
    }
    look()
  }, words)
  return () => page.evaluate(() => {
    const win = window as unknown as { frames: Frame[]; watching: boolean }
    win.watching = false
    return win.frames
  })
}

/** Once a word is on the screen, it stays there and is never there two times. */
function expectOnce(frames: Frame[], words: string[]) {
  for (const [i, word] of words.entries()) {
    const counts = frames.map(frame => frame.counts[i]!)
    const first = counts.indexOf(1)
    expect(first, `${word} is on the screen`).toBeGreaterThanOrEqual(0)
    expect(new Set(counts.slice(first)), word).toEqual(new Set([1]))
    expect(new Set(counts.slice(0, first)).has(2), word).toBe(false)
  }
}

test.describe.configure({ mode: 'parallel' })
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

for (const phone of [true, false]) {
  test.describe(phone ? 'phone' : 'desktop', () => {
    test.use(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 800 } })
    let project: FixtureProject
    let session: FakeSession

    test.beforeEach(async ({ page, request }) => {
      project = await createFixtureProject(request)
      session = new FakeSession(project, 'claude')
      await page.addInitScript(() => localStorage.setItem('yaco-agent-view', 'chat'))
    })
    test.afterEach(async () => {
      try { session?.dispose() } finally { await project.dispose() }
    })

    const open = async (page: Page, { long = true } = {}) => {
      if (long) for (let n = 0; n < 12; n++) session.write('assistant', `Old reply ${n}.\n\nIt has two paragraphs.`)
      session.write('user', 'Tell me more')
      session.hook('UserPromptSubmit', 'A')
      await page.goto('/')
      await waitForAppReady(page)
      await selectProject(page, project.name)
      await (phone ? page : activityPanel(page)).getByText(session.name, { exact: true }).first().click()
      await expect(chat(page).getByText('Tell me more')).toBeVisible()
      await expect.poll(() => existsSync(session.liveText)).toBe(true)
    }

    for (const long of [true, false]) {
      test(`the text grows, and its record takes its place without a move (${long ? 'long' : 'short'} chat)`, async ({ page }) => {
        await open(page, { long })
        const words = ['Alpha', 'Bravo', 'Charlie', 'Delta']
        const stop = await watchFrames(page, words)
        const first = session.reply('A')
        first.piece('    ## Alpha\n\n') // The log has no space at the ends.
        await expect(preview(page).getByRole('heading', { name: 'Alpha' })).toBeVisible()
        first.piece('A line with **Bravo**.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n')
        await expect(preview(page).getByRole('table')).toBeVisible()
        first.piece('```ts\nconst Charlie = 1\n```\n', true)
        await expect(preview(page)).toContainText('Charlie')
        first.log()
        await expect(preview(page)).toHaveCount(0)
        const second = session.reply('A')
        second.piece('## Next\n\n')
        second.piece('Delta is last.', true)
        await expect(preview(page)).toContainText('Delta')
        second.log()
        await expect(preview(page)).toHaveCount(0)
        session.hook('Stop', 'A')
        await expect(page.getByTestId('chat-working')).toHaveText('')
        const frames = await stop()
        expectOnce(frames, words)
        const changes = frames.flatMap((frame, i) => (i > 0 && frames[i - 1]!.preview && !frame.preview ? [[frames[i - 1]!, frame] as const] : []))
        expect(changes).toHaveLength(2)
        for (const [before, after] of changes) {
          expect(Math.abs(after.above - before.above)).toBeLessThanOrEqual(1)
          expect(Math.abs(after.bottom - before.bottom)).toBeLessThanOrEqual(1)
        }
      })
    }

    test('two replies with the same first sentence are both there once', async ({ page }) => {
      await open(page)
      const stop = await watchFrames(page, ['Echo', 'Foxtrot'])
      const first = session.reply('A')
      first.piece('Done.\n\n')
      first.piece('Echo is good.', true)
      first.log()
      await expect(chat(page).getByText('Echo is good.')).toBeVisible()
      const second = session.reply('A')
      second.piece('Done.\n\n')
      await page.waitForTimeout(300)
      await expect(chat(page).getByText('Done.')).toHaveCount(1)
      second.piece('Foxtrot is good.', true)
      await expect(preview(page)).toContainText('Foxtrot is good.')
      await expect(chat(page).getByText('Done.')).toHaveCount(2)
      second.log()
      await expect(preview(page)).toHaveCount(0)
      expectOnce(await stop(), ['Echo', 'Foxtrot'])
    })

    test('an interrupt leaves what the log has', async ({ page }) => {
      await open(page)
      const reply = session.reply('A')
      reply.piece('Golf goes on')
      await expect(preview(page)).toBeVisible()
      reply.log()
      session.write('interrupted')
      await expect(chat(page).getByText('Interrupted')).toBeVisible()
      await expect(preview(page)).toHaveCount(0)
      await expect(chat(page).getByText('Golf goes on')).toHaveCount(1)
      reply.piece(' and on')
      await page.waitForTimeout(300)
      await expect(chat(page).getByText('Golf goes on')).toHaveCount(1)
    })

    test('a user who scrolled up reads on, and the pill tells of the text', async ({ page }) => {
      await open(page)
      const reply = session.reply('A')
      reply.piece('Hotel one.\n\n')
      await expect(preview(page)).toBeVisible()
      await page.getByTestId('chat-scroller').evaluate(el => { el.scrollTop = -200 })
      const row = chat(page).getByText('Old reply 10.')
      await expect(row).toBeVisible()
      const y = (await row.boundingBox())!.y
      const pill = page.getByRole('button', { name: 'New messages' })
      await expect(pill).toHaveCount(0)
      reply.piece('India two.\n\n', true)
      await expect(pill).toBeVisible()
      reply.log()
      await page.waitForTimeout(300)
      expect(Math.abs((await row.boundingBox())!.y - y)).toBeLessThanOrEqual(1)
      await pill.click()
      await expect(chat(page).getByText('India two.')).toBeVisible()
      await expect(chat(page).getByText('Hotel one.')).toHaveCount(1)
      await expect(preview(page)).toHaveCount(0)
    })

    test('the file is gone after the last Chat closes', async ({ page }) => {
      await open(page)
      await page.goto('about:blank')
      await expect.poll(() => existsSync(session.liveText), { timeout: 15_000 }).toBe(false)
      session.reply('A').piece('Nobody looks.')
      expect(existsSync(session.liveText)).toBe(false)
    })
  })
}
