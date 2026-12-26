import { test, expect, type Page } from './helpers/test'
import { existsSync } from 'node:fs'
import { ephemeralYacoHome } from './helpers/cleanup'
import { DEVICES, FakeSession, openChat } from './helpers/chat'
import { createFixtureProject, onlyOwnInBell, seedSession, type FixtureProject } from './helpers/workspace'

// The user leads agents from the phone between other things: most answers come while nobody looks.

test.use(DEVICES.phone)
test.describe.configure({ mode: 'parallel' })
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

const LONG = Array.from({ length: 40 }, (_, n) => `text line ${n}`).join('\n\n')

let project: FixtureProject
let session: FakeSession
test.beforeEach(async ({ request }) => {
  project = await createFixtureProject(request)
  session = new FakeSession(project, 'claude')
  session.cwd = project.path
  session.write('user', 'Look at README.md')
  session.write('assistant', 'It is short.')
})
test.afterEach(async () => {
  try { session.dispose() } finally { await project.dispose() }
})

const scroller = (page: Page) => page.getByTestId('chat-scroller')
const topOf = (page: Page, text: string) => scroller(page).getByText(text, { exact: true })
  .evaluate(el => el.getBoundingClientRect().top - el.closest('[data-testid="chat-scroller"]')!.getBoundingClientRect().top)
const work = () => {
  session.write('user', 'Write the report')
  session.write('assistant', LONG)
  session.write('turnEnd', 60_000)
  session.setStatus('idle')
}
const setHidden = (page: Page, hidden: boolean) => page.evaluate((hidden) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') })
  document.dispatchEvent(new Event('visibilitychange'))
}, hidden)
const readsFromStart = async (page: Page) => {
  await expect.poll(() => topOf(page, 'text line 0').catch(() => null)).toBeCloseTo(8, 0)
  await page.getByRole('button', { name: 'Newest messages' }).tap()
  await expect(scroller(page).getByText('text line 39', { exact: true })).toBeInViewport()
  await page.waitForTimeout(500)
  await expect(scroller(page).getByText('text line 39', { exact: true })).toBeInViewport()
}

test('a long answer that came while another pane was open is there from its start', async ({ page }) => {
  session.setStatus('processing')
  await openChat(page, project, session, 'phone')
  await expect(scroller(page).getByText('It is short.')).toBeVisible()
  await page.getByRole('button', { name: 'Browse', exact: true }).tap()
  work()
  await page.waitForTimeout(500)
  await page.getByRole('button', { name: 'Terminal', exact: true }).tap()
  await readsFromStart(page)
})

test('a long answer that came while the phone was in the pocket is there from its start', async ({ page, context }) => {
  session.setStatus('processing')
  await openChat(page, project, session, 'phone')
  await expect(scroller(page).getByText('It is short.')).toBeVisible()
  await setHidden(page, true)
  await context.setOffline(true)
  work()
  await page.waitForTimeout(1500)
  await context.setOffline(false)
  await setHidden(page, false)
  await readsFromStart(page)
})

test('after a send and a look at another chat, a long chat has only its end, and the answer is there from its start', async ({ page }) => {
  const other = new FakeSession(project, 'claude')
  try {
    other.write('assistant', 'The other log')
    session.setStatus('processing')
    await openChat(page, project, session, 'phone')
    for (let i = 0; i < 150; i++) session.write('assistant', `Line ${i}.`)
    await expect(scroller(page).getByText('Line 149.')).toBeVisible()
    const go = async ({ name }: FakeSession) => {
      await page.goBack()
      await page.getByTestId('mobile-browse').getByText(name, { exact: true }).tap()
    }
    await page.getByRole('textbox', { name: /message/i }).fill('Write the report')
    await page.getByRole('button', { name: 'Send', exact: true }).tap()
    await go(other)
    await expect(scroller(page).getByText('The other log')).toBeVisible()
    session.write('assistant', LONG)
    session.write('turnEnd', 60_000)
    session.setStatus('idle')
    await page.waitForTimeout(500)
    await go(session)
    await expect.poll(() => topOf(page, 'text line 0').catch(() => null)).toBeCloseTo(8, 0)
    expect(await scroller(page).locator('.chat-block').count()).toBeLessThan(70)
    await readsFromStart(page)
  } finally {
    other.dispose()
  }
})

test('a chat whose last answer is far above its work comes back at its end', async ({ page }) => {
  const other = new FakeSession(project, 'claude')
  try {
    other.write('assistant', 'The other log')
    session.write('user', 'Write the report')
    session.write('assistant', LONG)
    session.write('user', 'Now check it')
    for (let i = 0; i < 60; i++) session.write('run', `echo check ${i}`, 'ok')
    session.setStatus('processing')
    await openChat(page, project, session, 'phone')
    const go = async ({ name }: FakeSession) => {
      await page.goBack()
      await page.getByTestId('mobile-browse').getByText(name, { exact: true }).tap()
    }
    const oldAnswer = scroller(page).getByText('text line 0', { exact: true })
    await expect(oldAnswer).toBeAttached()
    await page.getByRole('textbox', { name: 'Message' }).fill('wait: and send it')
    await page.getByRole('button', { name: 'Send', exact: true }).tap()
    await expect(page.getByTestId('chat-sent')).toBeVisible()
    await go(other)
    await expect(scroller(page).getByText('The other log')).toBeVisible()
    await go(session)
    await expect(oldAnswer).toBeAttached() // From an older page.
    await page.waitForTimeout(500)
    expect(await scroller(page).evaluate(el => Math.round(el.scrollTop))).toBe(0)
  } finally {
    other.dispose()
  }
})

test('an answer that the user saw to its end before they left does not go back to its start', async ({ page, context }) => {
  session.setStatus('processing')
  session.hook('UserPromptSubmit', 'A')
  await openChat(page, project, session, 'phone')
  await expect.poll(() => existsSync(session.liveText)).toBe(true)
  const reply = session.reply('A')
  reply.piece(LONG, true)
  await expect.poll(() => topOf(page, 'text line 0').catch(() => null)).toBeCloseTo(8, 0)
  await page.getByRole('button', { name: 'Newest messages' }).tap()
  const end = scroller(page).getByText('text line 39', { exact: true })
  await expect(end).toBeInViewport()
  await setHidden(page, true)
  await context.setOffline(true)
  reply.log()
  session.write('turnEnd', 60_000)
  session.setStatus('idle')
  await page.waitForTimeout(1500)
  await context.setOffline(false)
  await setHidden(page, false)
  await expect(scroller(page).locator('[data-block]').getByText('text line 39', { exact: true })).toBeAttached() // From the log.
  await page.waitForTimeout(500)
  await expect(end).toBeInViewport()
})

test('a tap that meets a notice in the moment it comes goes to what was there', async ({ page }) => {
  await onlyOwnInBell(page, project)
  await openChat(page, project, session, 'phone')
  const name = page.getByTitle('Other sessions')
  const { x, y, width, height } = (await name.boundingBox())!
  await page.evaluate(([x, y]) => {
    new MutationObserver((_, observer) => {
      if (!document.querySelector('[data-testid="mobile-notice"]')) return
      observer.disconnect()
      ;(document.elementFromPoint(x!, y!)!.closest('button') as HTMLElement).click()
    }).observe(document.body, { childList: true, subtree: true })
  }, [x + width / 2, y + height / 2])
  const handle = `asks-${session.name}`
  seedSession({
    handle, sessionPath: project.path, status: 'blocked', blockReason: 'question', statusEnteredAt: new Date().toISOString(),
    spawnedBy: 'user:web', notice: 'Plain or bold?', pid: process.pid,
  })
  await expect(page.getByTestId('sessions-over-chat')).toBeVisible({ timeout: 15_000 })
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('sessions-over-chat')).toHaveCount(0)
  await page.getByTestId('mobile-notice').tap()
  await expect(name).toContainText(handle)
})
