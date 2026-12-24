import { expect, test } from '@playwright/test'

const NOTICE = 'The app (0.1.0) is older than yaco (0.2.0). Update yaco-app and restart it.'

test('the server has no notice when the app and yaco are of one release', async ({ request }) => {
  expect(await (await request.get('/api/version')).json()).toEqual({ notice: null })
})

test('a server from before this route gives a notice', async ({ page }) => {
  await page.route('**/api/version', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await page.goto('/')
  await expect(page.getByText('The app is older than this page. Restart yaco-app.')).toBeVisible()
})

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`a notice stays until it is closed, and a new one replaces it (${viewport.width} px)`, async ({ page }) => {
    await page.setViewportSize(viewport)
    let asked = 0
    let notice: string | null = NOTICE
    await page.route('**/api/version', route => { asked++; return route.fulfill({ json: { notice } }) })
    const showAgain = async () => {
      const before = asked
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await expect.poll(() => asked).toBe(before + 1)
    }
    await page.goto('/')
    await expect(page.getByText(NOTICE)).toBeVisible()
    await page.getByRole('button', { name: 'Close toast' }).click()
    await expect(page.getByText(NOTICE)).toHaveCount(0)
    await showAgain()
    await expect(page.getByText(NOTICE)).toHaveCount(0)
    notice = 'Restart yaco-app.'
    await showAgain()
    await expect(page.getByText(notice)).toBeVisible()
    notice = null
    await showAgain()
    await expect(page.getByText('Restart yaco-app.')).toHaveCount(0)
  })
}
