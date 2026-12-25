import { test, expect, type Page } from '@playwright/test'
import { DEVICES, FakeSession, openChat, type Device } from './helpers/chat'
import { createFixtureProject, type FixtureProject } from './helpers/workspace'

// The work of an older turn is one line. What the user reads never moves.

const chat = (page: Page) => page.getByTestId('chat-view')
const scroller = (page: Page) => page.getByTestId('chat-scroller')
const folds = (page: Page) => page.getByTestId('chat-turn-fold')
const topOf = (page: Page, text: string): Promise<number> => scroller(page).evaluate((el, wanted) => {
  const row = [...el.querySelectorAll('.chat-block')].find(block => block.textContent!.includes(wanted))
  return row ? row.getBoundingClientRect().top : NaN
}, text)
const rest = (page: Page) => page.evaluate(async () => { for (let i = 0; i < 8; i++) await new Promise(requestAnimationFrame) })
const scrollTo = async (page: Page, fromEnd: number) => {
  await scroller(page).evaluate((el, by) => { el.scrollTop = -by }, fromEnd)
  await rest(page)
}

/** From the end of each of these to the start of the next one. */
const gapsBelow = (page: Page, selector: string): Promise<number[]> => scroller(page).evaluate((el, wanted) => {
  const boxes = [...el.querySelectorAll(wanted)].map(row => row.getBoundingClientRect())
  return boxes.slice(1).map((box, i) => Math.round(box.top - boxes[i]!.bottom))
}, selector)

const tall = (name: string) => `${name}\n\n${Array.from({ length: 12 }, (_, i) => `${name} line ${i}`).join('\n\n')}`
function writeTurn(session: FakeSession, n: number): void {
  session.write('user', `prompt ${n}.`)
  session.write('assistant', `plan ${n}.`)
  session.write('run', `make ${n}`, 'ok')
  session.write('assistant', tall(`step ${n}.`))
  session.write('run', `test ${n}`, 'ok')
  session.write('assistant', tall(`answer ${n}.`))
}

for (const device of Object.keys(DEVICES) as Device[]) {
  test.describe(device, () => {
    test.use(DEVICES[device])
    let project: FixtureProject
    let session: FakeSession
    test.beforeEach(async ({ request }) => {
      project = await createFixtureProject(request)
      session = new FakeSession(project, 'claude')
    })
    test.afterEach(async () => {
      session.dispose()
      await project.dispose()
    })

    test('folds with the next prompt, and opens and closes in place', async ({ page }) => {
      writeTurn(session, 1)
      await openChat(page, project, session, device)
      await expect(scroller(page).getByText('plan 1.')).toBeAttached()
      await expect(folds(page)).toHaveCount(0)

      writeTurn(session, 2)
      await expect(folds(page)).toHaveText('2 steps · 2 messages')
      await expect(scroller(page).getByText('plan 1.')).toHaveCount(0)
      await expect(scroller(page).getByText('plan 2.')).toBeAttached()

      const line = folds(page).getByRole('button')
      await line.scrollIntoViewIfNeeded()
      await rest(page)
      const [above, at] = [await topOf(page, 'prompt 1.'), (await line.boundingBox())!.y]
      for (const isOpen of [true, false, true]) {
        await line.click()
        await expect(line).toHaveAttribute('aria-expanded', String(isOpen))
        await rest(page)
        expect(Math.abs((await line.boundingBox())!.y - at)).toBeLessThanOrEqual(1)
        expect(Math.abs(await topOf(page, 'prompt 1.') - above)).toBeLessThanOrEqual(1)
      }
      await expect(scroller(page).getByText('plan 1.')).toBeAttached()
      session.write('user', 'prompt 3.')
      await scrollTo(page, 0)
      await expect(folds(page)).toHaveCount(2)
      await expect(scroller(page).getByText('plan 1.')).toBeAttached()
      await expect(scroller(page).getByText('plan 2.')).toHaveCount(0)
    })

    test('rows of one line are close on a phone, and a tap opens the one below the finger', async ({ page }) => {
      session.write('assistant', 'Above.')
      session.write('run', 'make a', 'ok')
      session.write('user', `<yaco-message from="w-a">\nA message\n${'word '.repeat(60)}\n</yaco-message>`)
      session.write('run', 'make b', 'ok')
      session.write('assistant', 'Below.')
      await openChat(page, project, session, device)
      const rows = scroller(page).locator('.chat-block button[aria-expanded]')
      await expect(rows).toHaveCount(3)
      const middles = await rows.evaluateAll(all => all.map((row) => { const box = row.getBoundingClientRect(); return (box.top + box.bottom) / 2 }))
      const distance = device === 'phone' ? 30 : 38
      expect(middles.slice(1).map((middle, i) => middle - middles[i]!)).toEqual([distance, distance])
      const box = (await rows.nth(1).boundingBox())!
      for (const n of [2, 1, 0]) {
        await page.mouse.click(box.x + box.width / 2, middles[n]! + (n === 2 ? 12 : n === 0 ? -12 : 0))
        await expect(rows.nth(n)).toHaveAttribute('aria-expanded', 'true')
        await expect(scroller(page).locator('.chat-block button[aria-expanded=true]')).toHaveCount(3 - n)
      }
      expect(await gapsBelow(page, '.chat-block:has(button[aria-expanded])')).toEqual([12, 12])
    })

    test('the calls of a group are close too, but none lies over the text of an open one', async ({ page }) => {
      for (const name of ['a', 'b', 'c']) session.write('run', `make ${name}`, 'ok')
      await openChat(page, project, session, device)
      await scroller(page).getByRole('button', { name: /^Ran 3 commands/ }).click()
      const call = page.getByTestId('chat-tool-call')
      expect(await gapsBelow(page, '[data-testid=chat-tool-call]')).toEqual(device === 'phone' ? [-4, -4] : [0, 0])
      await call.first().getByRole('button').first().click()
      await expect(call.first().getByLabel('Result', { exact: true })).toBeVisible()
      expect(await gapsBelow(page, '[data-testid=chat-tool-call]')).toEqual(device === 'phone' ? [0, -4] : [0, 0])
    })

    test('does not fold what the user reads further up', async ({ page }) => {
      writeTurn(session, 1)
      await openChat(page, project, session, device)
      await expect(scroller(page).getByText('answer 1. line 11')).toBeInViewport()
      await scrollTo(page, 500)
      const before = await topOf(page, 'step 1.')
      session.write('user', 'prompt 2.')
      await expect(chat(page).getByRole('button', { name: 'New messages' })).toBeVisible()
      await rest(page)
      expect(await topOf(page, 'step 1.')).toBe(before)
      await expect(folds(page)).toHaveCount(0)
    })

    test('older pages move nothing, also inside an opened turn', async ({ page }) => {
      for (let n = 0; n < 60; n++) writeTurn(session, n)
      await openChat(page, project, session, device)
      await expect(scroller(page).getByText('answer 59. line 11')).toBeInViewport()
      const names = () => scroller(page).evaluate((el) => {
        const { top } = el.getBoundingClientRect()
        return [...el.querySelectorAll<HTMLElement>('[data-block]')].filter(b => b.getBoundingClientRect().top > top).map(b => b.dataset.block!)
      })
      for (let round = 0; round < 12; round++) {
        // A line at the start of what is loaded has the most to gain from an older page.
        if (round % 3 === 1) await folds(page).first().getByRole('button').evaluate((el: HTMLElement) => el.click())
        await rest(page)
        const [key] = await names()
        const place = () => scroller(page).evaluate((el, block) => {
          const { top } = el.getBoundingClientRect()
          return el.querySelector(`[data-block="${block}"]`)!.getBoundingClientRect().top - top
        }, key!)
        const before = await place()
        const height = await scroller(page).evaluate(el => el.scrollHeight)
        await page.waitForTimeout(150)
        expect(Math.abs(await place() - before), `round ${round}, ${height} px`).toBeLessThanOrEqual(1)
        await scroller(page).evaluate((el) => { el.scrollTop -= 900 })
      }
    })

    test('a prompt that is chosen in the list opens its turn', async ({ page }) => {
      for (let n = 1; n < 6; n++) writeTurn(session, n)
      await openChat(page, project, session, device)
      await page.addStyleTag({ content: '[data-sonner-toaster] { display: none }' })
      await expect(folds(page)).toHaveCount(4)
      await chat(page).getByRole('button', { name: /^Your prompts/ }).click()
      await chat(page).getByRole('group', { name: 'Your prompts' }).getByRole('button', { name: /prompt 2\./ }).click()
      await expect(scroller(page).getByText('plan 2.')).toBeInViewport()
      await expect(scroller(page).getByText('plan 3.')).toHaveCount(0)
      await rest(page)
      const box = (await scroller(page).boundingBox())!
      expect(Math.abs(await topOf(page, 'prompt 2.') - box.y - 8)).toBeLessThanOrEqual(1)
    })
  })
}
