import { existsSync } from 'node:fs'
import { test, expect, type Page } from './helpers/test'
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
      await expect(folds(page)).toHaveCount(4)
      await chat(page).getByRole('button', { name: /^Your prompts/ }).click()
      await chat(page).getByRole('group', { name: 'Your prompts' }).getByRole('button', { name: /prompt 2\./ }).click()
      await expect(scroller(page).getByText('plan 2.')).toBeInViewport()
      await expect(scroller(page).getByText('plan 3.')).toHaveCount(0)
      await rest(page)
      const box = (await scroller(page).boundingBox())!
      expect(Math.abs(await topOf(page, 'prompt 2.') - box.y - 8)).toBeLessThanOrEqual(1)
    })

    test('the line New stands above a fold that holds the first new row', async ({ page }) => {
      writeTurn(session, 1)
      await openChat(page, project, session, device)
      await expect(scroller(page).getByText('answer 1. line 11')).toBeInViewport()
      session.write('user', 'prompt 2.')
      session.write('assistant', tall('plan 2.'))
      await expect(scroller(page).getByText('plan 2. line 11')).toBeInViewport()
      await scrollTo(page, 300)
      session.write('run', 'make 2', 'ok')
      session.write('assistant', 'step 2.')
      session.write('run', 'test 2', 'ok')
      session.write('assistant', tall('answer 2.'))
      session.write('user', 'prompt 3.')
      session.write('assistant', tall('answer 3.'))
      const pill = chat(page).getByRole('button', { name: 'New messages' })
      await expect(pill).toBeVisible()
      await rest(page)
      await expect(folds(page)).toHaveCount(1)
      await pill.click()
      await expect(folds(page)).toHaveCount(2)
      const line = scroller(page).getByRole('separator', { name: 'New' })
      const fold = folds(page).last().getByRole('button')
      const gap = async () => (await fold.boundingBox())!.y - (await line.boundingBox())!.y
      await expect(line).toBeInViewport()
      const before = await gap()
      expect(before).toBeGreaterThan(0)
      expect(before).toBeLessThan(60)
      await fold.click()
      await expect(scroller(page).getByText('step 2.', { exact: true })).toBeAttached()
      await rest(page)
      await expect(line).toHaveCount(1)
      expect(await gap()).toBe(before)
    })

    if (device === 'desktop') {
      test('Cmd+F opens the turn that has the match, and no other turn', async ({ page }) => {
        for (let n = 1; n < 6; n++) writeTurn(session, n)
        await openChat(page, project, session, device)
        await expect(folds(page)).toHaveCount(4)
        await scroller(page).getByText('answer 5. line 11').click()
        await page.keyboard.press('ControlOrMeta+f')
        const bar = chat(page).getByRole('search')
        await page.keyboard.type('step 2. line 5')
        await expect(bar.getByRole('status')).toHaveText('1')
        await expect(scroller(page).getByText('plan 2.')).toHaveCount(0)
        await page.keyboard.press('Enter')
        await expect(scroller(page).getByText('step 2. line 5')).toBeInViewport()
        expect(await page.evaluate(() => CSS.highlights.get('chat-find-now')!.size)).toBe(1)
        await expect(scroller(page).getByText('plan 2.')).toBeAttached()
        for (const n of [1, 3, 4]) await expect(scroller(page).getByText(`plan ${n}.`)).toHaveCount(0)
        await page.keyboard.press('ControlOrMeta+a')
        await page.keyboard.type('answer 3. line 5')
        await page.keyboard.press('Enter')
        await expect(scroller(page).getByText('answer 3. line 5')).toBeInViewport()
        await expect(scroller(page).getByText('plan 3.')).toHaveCount(0) // An answer is in no fold.
      })
    }

    if (device === 'phone') {
      test('a stop near the end is still a stop after another pane', async ({ page }) => {
        writeTurn(session, 1)
        session.write('user', 'prompt 2.')
        session.setStatus('processing')
        session.hook('UserPromptSubmit', 'A')
        await openChat(page, project, session, device)
        await expect.poll(() => existsSync(session.liveText)).toBe(true)
        const reply = session.reply('A')
        const arrow = chat(page).getByRole('button', { name: 'Newest messages' })
        for (let n = 0; n < 60 && !(await arrow.isVisible()); n++) {
          reply.piece(`text line ${n}.\n\n`)
          await expect(scroller(page).getByText(`text line ${n}.`, { exact: true })).toBeAttached() // A slow page would get two at once, and stop further up.
          await page.waitForTimeout(150)
        }
        await expect(arrow).toBeVisible()
        await page.waitForTimeout(300)
        const at = () => scroller(page).evaluate(el => el.scrollTop)
        expect(await at()).toBeGreaterThan(-32)
        const before = await topOf(page, 'text line 0.')
        await page.getByRole('button', { name: 'Browse', exact: true }).click()
        await expect(scroller(page)).toBeHidden()
        await page.getByRole('button', { name: 'Terminal', exact: true }).click()
        await expect(scroller(page)).toBeVisible()
        await page.waitForTimeout(500)
        reply.piece('more.\n\nand more.\n\nand the last.', true)
        await page.waitForTimeout(500)
        expect(Math.abs(await topOf(page, 'text line 0.') - before)).toBeLessThanOrEqual(1)
        await expect(arrow).toBeVisible()
      })
      for (const [name, goesOn, leaves] of [['is the answer', false, false], ['goes into the fold', true, false], ['goes into the fold behind another pane', true, true]] as const) {
        test(`the next prompt does not move a long text that the user reads on, when it ${name}`, async ({ page }) => {
          writeTurn(session, 1)
          session.write('user', 'prompt 2.')
          session.write('assistant', 'plan 2.')
          session.write('run', 'make 2', 'ok')
          session.write('assistant', 'more 2.')
          session.setStatus('processing')
          session.hook('UserPromptSubmit', 'A')
          await openChat(page, project, session, device)
          await expect(scroller(page).getByText('more 2.')).toBeInViewport()
          await expect.poll(() => existsSync(session.liveText)).toBe(true)
          const reply = session.reply('A')
          for (let from = 0; from < 40; from += 10) {
            reply.piece(`${Array.from({ length: 10 }, (_, n) => `text line ${from + n}.`).join('\n\n')}\n\n`)
            await page.waitForTimeout(150)
          }
          await expect(chat(page).getByRole('button', { name: 'Newest messages' })).toBeVisible()
          const lineTop = () => scroller(page).evaluate(el => [...el.querySelectorAll('p')].find(p => p.textContent === 'text line 5.')?.getBoundingClientRect().top ?? NaN)
          let left = NaN
          if (leaves) {
            await scroller(page).evaluate((el) => { el.scrollTop += 60 }) // The live text fills the view.
            await page.waitForTimeout(300)
            left = await lineTop()
            await page.getByRole('button', { name: 'Browse', exact: true }).click()
            await expect(scroller(page)).toBeHidden()
          }
          reply.piece('text line 40.', true)
          reply.log()
          if (goesOn) {
            session.write('run', 'test 2', 'ok')
            session.write('assistant', 'answer 2.')
          }
          session.write('user', 'prompt 3.')
          session.write('assistant', tall('answer 3.'))
          await page.waitForTimeout(500)
          if (leaves) {
            await page.getByRole('button', { name: 'Terminal', exact: true }).click()
            await expect(async () => expect(Math.abs(await lineTop() - left)).toBeLessThanOrEqual(2)).toPass()
            await expect(scroller(page).getByText('plan 2.')).toHaveCount(1)
            return
          }
          // The reader is at the last line that was there.
          const moved = await scroller(page).evaluate(async (el) => {
            const row = () => [...el.querySelectorAll('p')].find(p => p.textContent === 'text line 5.')?.getBoundingClientRect().top ?? NaN
            el.scrollTop = 0
            await new Promise(requestAnimationFrame)
            const before = row()
            await new Promise(done => setTimeout(done, 400))
            return row() - before
          })
          expect(Math.abs(moved)).toBeLessThanOrEqual(1)
          await expect(scroller(page).getByText('text line 40.')).toBeAttached()
          await expect(scroller(page).getByText('plan 2.')).toHaveCount(goesOn ? 1 : 0)
          await expect(folds(page)).toHaveCount(2)
        })
      }
    }
  })
}
