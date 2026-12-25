import { test, expect } from '@playwright/test'
import { createFixtureProject, waitForAppReady } from './helpers/workspace'

test('the theme that the user picked stays after a reload', async ({ page, request }) => {
  const project = await createFixtureProject(request)
  const theme = () => page.evaluate(() => document.documentElement.dataset.theme ?? 'light')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await waitForAppReady(page)
  await page.getByRole('button', { name: 'Toggle theme' }).click()
  expect(await theme()).toBe('dark')
  await page.reload()
  expect(await theme()).toBe('dark')
  await waitForAppReady(page)
  await page.getByRole('button', { name: 'Toggle theme' }).click()
  await page.reload()
  expect(await theme()).toBe('light')
  await project.dispose()
})

test('a picked theme applies at once and is there before the app starts', async ({ page, request }) => {
  const project = await createFixtureProject(request)
  const ground = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  const bar = () => page.locator('meta[name="theme-color"]').getAttribute('content')
  const loaded: string[] = []
  page.on('request', r => { if (r.resourceType() === 'script') loaded.push(r.url()) })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await waitForAppReady(page)
  const solarized = [await ground(), await bar()]

  await page.getByRole('button', { name: 'Theme colors' }).click()
  const items = page.getByRole('menuitemradio')
  await expect(items.first()).toHaveAttribute('aria-checked', 'true')
  test.skip(await items.count() < 2, 'Solarized is the only theme')
  const before = loaded.length
  await items.nth(1).click()
  await expect.poll(ground).not.toBe(solarized[0])
  expect(await bar()).not.toBe(solarized[1])
  expect(loaded.length).toBe(before + 1)
  const picked = [await ground(), await bar()]

  // Without the scripts of the app only index.html can have set the colors.
  await page.route(/\/assets\/.*\.js/, route => route.abort())
  await page.reload()
  expect([await ground(), await bar()]).toEqual(picked)
  await page.unrouteAll()

  await page.reload()
  await waitForAppReady(page)
  await page.getByRole('button', { name: 'Theme colors' }).click()
  await items.first().click()
  await expect.poll(ground).toBe(solarized[0])
  await page.reload()
  expect([await ground(), await bar()]).toEqual(solarized)
  await project.dispose()
})
