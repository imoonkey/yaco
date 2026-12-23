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
