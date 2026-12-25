import { readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { FakeSession, type Provider } from './helpers/chat'
import {
  activityPanel, createFixtureProject, sectionHeader, selectProject, waitForAppReady, type FixtureProject,
} from './helpers/workspace'

// Images in the chat composer: the real server stores them and the real CLI attaches
// them to a fake agent, which takes a path as its TUI does.

const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 } },
} as const
type Device = keyof typeof DEVICES

/** A picture that the browser draws: `size` pixels of one colour. */
const picture = async (page: Page, color: string): Promise<Buffer> => Buffer.from(await page.evaluate((fill) => {
  const canvas = Object.assign(document.createElement('canvas'), { width: 200, height: 150 })
  const context = canvas.getContext('2d')!
  context.fillStyle = fill
  context.fillRect(0, 0, 200, 150)
  return canvas.toDataURL('image/png').split(',')[1]!
}, color), 'base64')

const chat = (page: Page) => page.getByTestId('chat-view')
const composer = (page: Page) => chat(page).getByRole('textbox', { name: 'Message' })
const thumbs = (page: Page) => chat(page).locator('.chat-composer').getByRole('img')
const logged = (page: Page) => page.getByTestId('chat-scroller').locator('[data-chat-kind="user"]')
const pictures = (page: Page) => page.getByTestId('chat-scroller').getByRole('img', { name: /^Image/ })
const alert = (page: Page) => chat(page).getByRole('alert')

async function openChat(page: Page, project: FixtureProject, session: string, device: Device): Promise<void> {
  await page.goto('/')
  await waitForAppReady(page)
  await selectProject(page, project.name)
  await expect(sectionHeader(page, 'Sessions')).toBeVisible()
  await (device === 'phone' ? page : activityPanel(page)).getByText(session, { exact: true }).first().click()
  if (device === 'desktop') await page.getByRole('button', { name: 'Show chat', exact: true }).click()
  await expect(composer(page)).toBeEnabled()
}

/** With the button, as a user does. */
async function choose(page: Page, files: { name: string; mimeType: string; buffer: Buffer }[]): Promise<void> {
  const chooser = page.waitForEvent('filechooser')
  await chat(page).getByRole('button', { name: 'Attach images' }).click()
  await (await chooser).setFiles(files)
}

test.describe.configure({ mode: 'parallel' })
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

for (const device of Object.keys(DEVICES) as Device[]) {
  for (const provider of ['claude', 'codex'] as Provider[]) {
    test.describe(`${device}, ${provider}`, () => {
      test.use(DEVICES[device])
      let project: FixtureProject
      let session: FakeSession

      test.beforeEach(async ({ request }) => {
        project = await createFixtureProject(request)
        session = new FakeSession(project, provider)
      })
      test.afterEach(async () => {
        try { session?.dispose() } finally { await project.dispose() }
      })

      test('images are chosen, one is removed, and the others are sent with the text', async ({ page }) => {
        await openChat(page, project, session.name, device)
        const files = await Promise.all(['red', 'green', 'blue'].map(async color =>
          ({ name: `${color}.png`, mimeType: 'image/png', buffer: await picture(page, color) })))
        await choose(page, files)
        await expect(thumbs(page)).toHaveCount(3)
        for (const thumb of await thumbs(page).all()) {
          await expect.poll(() => thumb.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(200)
        }
        // They are private files of the runtime.
        const dir = join(ephemeralYacoHome()!, 'uploads')
        for (const name of readdirSync(dir)) expect(statSync(join(dir, name)).mode & 0o777).toBe(0o600)

        await chat(page).getByRole('button', { name: 'Remove image 2' }).click()
        await expect(thumbs(page)).toHaveCount(2)
        await composer(page).fill('What is in these?')
        if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/images-${device}-${provider}.png` })
        // A reload keeps the draft with its images.
        await page.reload()
        await expect(composer(page)).toHaveValue('What is in these?')
        await expect(thumbs(page)).toHaveCount(2)
        const sent = await thumbs(page).evaluateAll(all => all.map(img => (img as HTMLImageElement).src.split('/').at(-1)!))
        await chat(page).getByRole('button', { name: 'Send' }).click()
        await expect(page.getByTestId('chat-sent').getByRole('img')).toHaveCount(2)
        await expect(thumbs(page)).toHaveCount(0)

        await expect(logged(page)).toHaveText('What is in these?', { timeout: 15_000 })
        await expect(page.getByTestId('chat-sent')).toHaveCount(0)
        // The pictures come from the log now, also when the server deleted what was attached.
        const colors = () => pictures(page).evaluateAll(all => all.map((img) => {
          const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d')!
          canvas.drawImage(img as HTMLImageElement, 0, 0)
          return [...canvas.getImageData(0, 0, 1, 1).data.slice(0, 3)].join()
        }))
        await expect.poll(colors).toEqual(['255,0,0', '0,0,255'])
        for (const name of sent) rmSync(join(dir, name), { force: true })
        await page.reload()
        await expect.poll(colors).toEqual(['255,0,0', '0,0,255'])

        await pictures(page).last().click()
        const large = page.getByRole('dialog').getByRole('img')
        await expect(large).toBeVisible()
        expect((await large.boundingBox())!.width).toBe(200)
        if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/images-large-${device}-${provider}.png` })
        await page.keyboard.press('Escape')
        await expect(page.getByRole('dialog')).toHaveCount(0)
        if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/images-sent-${device}-${provider}.png` })
      })

      test('a wrong type and a large file are refused, and the draft stays', async ({ page }) => {
        await openChat(page, project, session.name, device)
        await composer(page).fill('look')
        await choose(page, [{ name: 'fake.png', mimeType: 'image/png', buffer: Buffer.from('<svg/>') }])
        await expect(alert(page)).toContainText('not a PNG, JPEG, GIF or WebP image')
        await choose(page, [{ name: 'large.png', mimeType: 'image/png', buffer: Buffer.alloc(10 * 1024 * 1024 + 1) }])
        await expect(alert(page)).toContainText('larger than 10 MB')
        await expect(thumbs(page)).toHaveCount(0)
        await expect(composer(page)).toHaveValue('look')
      })

      test('a refused send gives the text and the image back', async ({ page }) => {
        await openChat(page, project, session.name, device)
        await choose(page, [{ name: 'red.png', mimeType: 'image/png', buffer: await picture(page, 'red') }])
        await expect(thumbs(page)).toHaveCount(1)
        await composer(page).fill('look')
        session.press('h', 'a', 'l', 'f') // Somebody types in the terminal.
        await chat(page).getByRole('button', { name: 'Send' }).click()
        await expect(alert(page)).toContainText('unsent text', { timeout: 15_000 })
        await expect(composer(page)).toHaveValue('look')
        await expect(thumbs(page)).toHaveCount(1)
      })

      test('an image is pasted and dropped, and sent without text', async ({ page }) => {
        await openChat(page, project, session.name, device)
        const base64 = (await picture(page, 'red')).toString('base64')
        // The browser gives no script the clipboard of the user, so the events are made here.
        const give = (kind: 'paste' | 'drop') => composer(page).evaluate((input, [data, type]) => {
          const transfer = new DataTransfer()
          transfer.items.add(new File([Uint8Array.from(atob(data!), c => c.charCodeAt(0))], 'image.png', { type: 'image/png' }))
          const fields = { bubbles: true, cancelable: true }
          if (type === 'drop') input.dispatchEvent(new DragEvent('dragover', { ...fields, dataTransfer: transfer }))
          input.dispatchEvent(type === 'paste'
            ? new ClipboardEvent('paste', { ...fields, clipboardData: transfer })
            : new DragEvent('drop', { ...fields, dataTransfer: transfer }))
        }, [base64, kind])
        await give('paste')
        await expect(thumbs(page)).toHaveCount(1)
        await give('drop')
        await expect(thumbs(page)).toHaveCount(2)
        await chat(page).getByRole('button', { name: 'Send' }).click()
        await expect(page.getByTestId('chat-sent')).toHaveCount(1)
        await expect(page.getByTestId('chat-sent')).toHaveCount(0, { timeout: 15_000 })
        await expect(pictures(page)).toHaveCount(2)
        await expect(logged(page)).toHaveCount(0)
      })
    })
  }
}
