import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { DEVICES, FakeSession, openChat, type Device, type Provider } from './helpers/chat'
import { RECORDS } from './helpers/providerLog.mjs'
import { createFixtureProject, type FixtureProject } from './helpers/workspace'

// The subagents of an agent: their rows in the chat, and the transcript behind a row.

const SHOTS = process.env.E2E_SHOTS

test.describe.configure({ mode: 'parallel' })
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

const row = (page: Page, name: string) => page.getByRole('button', { name })

for (const device of Object.keys(DEVICES) as Device[]) {
  for (const provider of ['claude', 'codex'] as Provider[]) {
    test.describe(`${device}, ${provider}`, () => {
      test.use(DEVICES[device])
      let project: FixtureProject
      let session: FakeSession
      const shoot = async (page: Page, name: string) => {
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/${device}-${provider}-${name}.png` })
      }

      test.beforeEach(async ({ request }) => {
        project = await createFixtureProject(request)
        session = new FakeSession(project, provider)
        session.write('user', 'Look at both parts.')
      })
      test.afterEach(async () => {
        try { session?.dispose() } finally { await project.dispose() }
      })

      test('a row follows its subagent, and opens its transcript', async ({ page }) => {
        session.setStatus('processing')
        const parser = session.subagent('parser')
        const theme = session.subagent('theme', { failed: true })
        session.write('assistant', 'Two subagents are at work.')
        await openChat(page, project, session, device)
        // The sessions of other tests ask for approval, and on a phone a toast is over the Back bar.
        await page.addStyleTag({ content: '[data-sonner-toaster] { display: none }' })
        await expect(page.getByTestId('chat-subagents')).toHaveCount(1)
        await expect(row(page, 'Subagent parser, working')).toBeVisible()
        await expect(page.getByTestId('chat-subagent-step')).toHaveCount(0)
        parser.write(RECORDS[provider].run(2, 'make parser', 'It is green'))
        await expect(page.getByTestId('chat-subagent-step')).toContainText('make parser')
        theme.end()
        await expect(row(page, `Subagent theme, ${provider === 'claude' ? 'failed' : 'stopped'}`)).toBeVisible()
        await shoot(page, 'rows')
        const box = await row(page, 'Subagent parser, working').boundingBox()
        expect(box!.height).toBeGreaterThanOrEqual(device === 'phone' ? 44 : 30)

        await row(page, 'Subagent parser, working').click()
        const view = page.getByTestId('chat-subagent-view')
        await expect(view.getByText('Ran 1 command')).toBeVisible()
        await expect(view.getByText('A copy of the parent')).toHaveCount(0)
        await expect(page.getByRole('textbox', { name: 'Message' })).toBeHidden()
        // Nothing of the list below it shows through.
        const covers = await view.evaluate((element) => {
          const box = element.getBoundingClientRect()
          return [0.1, 0.3, 0.5, 0.7, 0.9].every(x => [8, 20, 34].every(y => element.contains(document.elementFromPoint(box.left + box.width * x, box.top + y))))
        })
        expect(covers).toBe(true)
        parser.write(RECORDS[provider].assistant(3, 'The parser is **correct**.'))
        await expect(view.getByText('The parser is correct.')).toBeVisible()
        parser.end()
        await expect(view.locator('header')).toContainText('parser')
        await expect(view.locator('header')).toContainText(/\d s|1m 05s/)
        await shoot(page, 'transcript')

        await view.getByRole('button', { name: 'Back' }).click()
        await expect(view).toHaveCount(0)
        await expect(row(page, 'Subagent parser, done')).toBeVisible()
        await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible()
        // The result is only in its own transcript.
        await expect(page.getByText('The parser is correct.')).toHaveCount(0)
        await expect(page.getByText('The result text')).toHaveCount(0)
      })

      test('going back keeps the place where the user reads', async ({ page }) => {
        for (let i = 0; i < 15; i++) session.write('assistant', `Early ${i}\n\nmore\n\nmore`)
        const parser = session.subagent('parser')
        parser.write(RECORDS[provider].assistant(2, 'Its own text.'))
        for (let i = 0; i < 15; i++) session.write('assistant', `Late ${i}\n\nmore\n\nmore`)
        await openChat(page, project, session, device)
        const target = row(page, 'Subagent parser, working')
        // The rows that come into view get their real height only then, so one scroll can miss.
        await expect(async () => {
          await target.evaluate(element => element.scrollIntoView({ block: 'center' }))
          await page.waitForTimeout(400)
          await expect(target).toBeInViewport({ timeout: 100 })
        }).toPass()
        const before = (await target.boundingBox())!.y
        await target.click()
        await expect(page.getByTestId('chat-subagent-view').getByText('Its own text.')).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(page.getByTestId('chat-subagent-view')).toHaveCount(0)
        await expect.poll(async () => Math.abs((await target.boundingBox())!.y - before)).toBeLessThan(2)
      })

      test('a permission request leads to the subagent that asks', async ({ page }) => {
        const parser = session.subagent('parser')
        parser.write(RECORDS[provider].assistant(2, 'I must remove the old cache.'))
        await openChat(page, project, session, device)
        session.request({ kind: 'command', command: 'rm -r cache', description: 'Remove it' }, { agent: { id: parser.id, type: 'Explore' } })
        const card = page.getByTestId('chat-permission')
        await card.getByRole('button', { name: 'From a subagent (Explore)' }).click()
        await expect(page.getByTestId('chat-subagent-view').getByText('I must remove the old cache.')).toBeVisible()
        await expect(card).toBeVisible()
        await shoot(page, 'permission')
        await card.getByRole('button', { name: 'Allow once' }).click()
        await expect(card).toHaveCount(0)
      })
    })
  }
}
