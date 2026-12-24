import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { FakeSession } from './helpers/chat'
import { activityPanel, createFixtureProject, sectionHeader, selectProject, waitForAppReady, type FixtureProject } from './helpers/workspace'

// The log of Claude is a tree: a prompt that was taken back, or rewound, stays in it.
// The chat shows only the branch that goes on. Codex goes on in a new log instead, which
// chat-switch.spec.ts covers.

const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 } },
} as const

const scroller = (page: Page) => page.getByTestId('chat-scroller')
const text = (page: Page, value: string) => scroller(page).getByText(value, { exact: true })

test.describe.configure({ mode: 'parallel' })
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

for (const device of ['phone', 'desktop'] as const) {
  test.describe(device, () => {
    test.use(DEVICES[device])
    let project: FixtureProject
    let session: FakeSession

    test.beforeEach(async ({ request }) => {
      project = await createFixtureProject(request)
      session = new FakeSession(project, 'claude')
    })
    test.afterEach(async () => {
      try { session?.dispose() } finally { await project.dispose() }
    })

    async function openChat(page: Page): Promise<void> {
      await page.goto('/')
      await waitForAppReady(page)
      await selectProject(page, project.name)
      await expect(sectionHeader(page, 'Sessions')).toBeVisible()
      await (device === 'phone' ? page : activityPanel(page)).getByText(session.name, { exact: true }).first().click()
      if (device === 'desktop') await page.getByRole('button', { name: 'Show chat', exact: true }).click()
      await expect(scroller(page)).toBeVisible()
    }
    const turns = (name: string, count: number) => {
      for (let i = 0; i < count; i++) {
        session.write('user', `${name} ask ${i}`)
        session.write('assistant', `${name} reply ${i}`)
      }
    }

    test('a corrected prompt takes the place of the one that was taken back', async ({ page }) => {
      turns('old', 1)
      const before = session.last
      session.write('user', 'Fix the tset')
      await openChat(page)
      await expect(text(page, 'Fix the tset')).toBeVisible()
      session.rewindTo(before)
      session.write('user', 'Fix the test')
      await expect(text(page, 'Fix the test')).toBeVisible()
      await expect(text(page, 'Fix the tset')).toHaveCount(0)
      await expect(text(page, 'old reply 0')).toBeVisible()
    })

    test('a rewind of several turns goes away at the end of the list, and holds still for a reader', async ({ page }) => {
      turns('old', 15)
      const before = session.last
      turns('left', 12)
      await openChat(page)
      await expect(text(page, 'left reply 11')).toBeVisible()
      await scroller(page).hover()
      await page.evaluate(() => { document.querySelector('[data-testid=chat-scroller]')!.scrollTop = -300 })
      const read = text(page, 'left reply 5')
      const top = (await read.boundingBox())!.y

      session.rewindTo(before)
      turns('new', 2)
      const pill = page.getByRole('button', { name: 'New messages' })
      await expect(pill).toBeVisible()
      expect(Math.abs((await read.boundingBox())!.y - top)).toBeLessThanOrEqual(1)

      await pill.click()
      await expect(text(page, 'new reply 1')).toBeVisible()
      await expect(scroller(page).getByText(/^left /)).toHaveCount(0)
      await expect(text(page, 'old reply 14')).toBeVisible()
    })

    test('a branch longer than the first page never shows, not even its end', async ({ page }) => {
      turns('old', 30)
      const before = session.last
      turns('left', 25)
      session.rewindTo(before)
      turns('new', 20)
      await page.addInitScript(() => {
        new MutationObserver(() => {
          if (/left (ask|reply)/.test(document.body?.textContent ?? '')) document.documentElement.dataset.sawLeft = 'true'
        }).observe(document, { childList: true, subtree: true, characterData: true })
      })
      await openChat(page)
      await expect(text(page, 'new reply 19')).toBeVisible()
      await expect.poll(async () => {
        await page.evaluate(() => { document.querySelector('[data-testid=chat-scroller]')!.scrollTop = -1e6 })
        return text(page, 'old ask 0').count()
      }).toBe(1)
      await expect(text(page, 'old reply 29')).toBeAttached()
      await expect(page.locator('html')).not.toHaveAttribute('data-saw-left', 'true')
    })
  })
}
