import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { DEVICES } from './helpers/chat'
import { createFixtureProject, seedSession, waitForAppReady, type FixtureProject } from './helpers/workspace'

// The projects on a phone: three rows of pills, and a control that opens the rest.

test.use(DEVICES.phone)

const NAMES = ['lumen-web', 'api', 'design-system-components-library', 'infra', 'checkout', 'docs', 'mobile-app', 'data-pipeline']

let projects: FixtureProject[] = []
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await Promise.all(projects.map(project => project.dispose()))
  projects = []
})

/** Shows only the projects of this test: other specs add theirs at the same time. */
async function openWith(page: Page, request: APIRequestContext, count: number, active = 0) {
  const run = Math.random().toString(36).slice(2, 6)
  for (let i = 0; i < count; i++) projects.push(await createFixtureProject(request, { name: `${NAMES[i % NAMES.length]}-${i}-${run}` }))
  const names = projects.map(project => project.name)
  await page.route('**/api/projects', async (route) => {
    const response = await route.fetch()
    const all = await response.json() as { name: string }[]
    await route.fulfill({ response, json: names.map(name => all.find(project => project.name === name)).filter(Boolean) })
  })
  await page.addInitScript(project => {
    if (!localStorage.getItem('yaco-ui-state')) localStorage.setItem('yaco-ui-state', JSON.stringify({ project }))
  }, names[active]!)
  await page.goto('/')
  await waitForAppReady(page)
  await expect(pill(page, active)).toHaveAttribute('data-active', 'true')
}

/** Each crashed session is one unread item of its project. */
function crash(i: number, sessions: number) {
  for (let n = 0; n < sessions; n++) {
    seedSession({
      pid: process.pid, handle: `crash-${n}-${projects[i]!.name}`, sessionPath: projects[i]!.path,
      status: 'crashed', exitCode: 2, statusEnteredAt: new Date().toISOString(), spawnedBy: 'user:web',
    })
  }
}

const strip = (page: Page) => page.locator('.project-strip')
const pill = (page: Page, i: number) => strip(page).getByRole('button', { name: projects[i]!.name })
const control = (page: Page) => strip(page).locator('[aria-expanded]')
const pills = (page: Page) => strip(page).locator('[data-pill]:not([data-hidden]) button')

/** The rows as the user sees them, by the top of each visible button. */
const rows = (page: Page) => strip(page).locator('button:visible').evaluateAll(buttons =>
  [...new Set(buttons.map(button => Math.round(button.getBoundingClientRect().top)))].length)
const sideways = (page: Page) => strip(page).evaluate(el => el.scrollWidth - el.clientWidth)

test('four projects: all are there and there is no control', async ({ page, request }) => {
  await openWith(page, request, 4)
  await expect(pills(page)).toHaveCount(4)
  await expect(control(page)).toHaveCount(0)
  expect(await rows(page)).toBeLessThanOrEqual(3)
  expect(await sideways(page)).toBe(0)
  for (const box of await Promise.all([0, 1, 2, 3].map(i => pill(page, i).boundingBox()))) {
    expect(box!.height).toBeGreaterThanOrEqual(34)
    expect(box!.width).toBeLessThanOrEqual(200)
  }
})

test('twelve projects: three rows, also after a turn of the phone', async ({ page, request }) => {
  await openWith(page, request, 12)
  await expect(control(page)).toHaveText(/^\+\d+$/)
  const upright = await pills(page).count()
  expect(await rows(page)).toBe(3)
  await page.setViewportSize({ width: 844, height: 390 })
  await expect.poll(() => pills(page).count()).toBeGreaterThan(upright)
  expect(await rows(page)).toBeLessThanOrEqual(3)
  await page.setViewportSize(DEVICES.phone.viewport)
  await expect(pills(page)).toHaveCount(upright)
  expect(await rows(page)).toBe(3)
})

for (const width of [360, 390, 430]) {
  test(`29 projects at ${width} px: the open one is there, and a tap on another closes the list`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 844 })
    await openWith(page, request, 29, 25)
    expect(await rows(page)).toBe(3)
    expect(await sideways(page)).toBe(0)
    await expect(pill(page, 25)).toBeInViewport({ ratio: 1 })
    await expect(pill(page, 24)).toHaveCount(0)
    const shown = await pills(page).count()
    await expect(control(page)).toHaveText(`+${29 - shown}`)
    await expect(control(page)).toHaveAttribute('aria-expanded', 'false')

    await control(page).tap()
    await expect(pills(page)).toHaveCount(29)
    await expect(control(page)).toHaveText('Less')
    await expect(control(page)).toHaveAttribute('aria-expanded', 'true')
    // The sessions stay in reach below the open list.
    const sessions = page.getByRole('button', { name: 'Sessions section' })
    await sessions.scrollIntoViewIfNeeded()
    await expect(sessions).toBeInViewport({ ratio: 1 })

    await control(page).tap()
    await expect(pills(page)).toHaveCount(shown)
    await expect(pill(page, 25)).toBeInViewport({ ratio: 1 })

    await control(page).tap()
    await pill(page, 28).tap()
    await expect(pill(page, 28)).toHaveAttribute('data-active', 'true')
    await expect(control(page)).toHaveAttribute('aria-expanded', 'false')
    await expect(pill(page, 28)).toBeInViewport({ ratio: 1 })
    expect(await rows(page)).toBe(3)
  })
}

test('the control has the unread sum of the hidden projects, and a badge moves no pill', async ({ page, request }) => {
  await page.route('**/api/sessions/counts', route => route.fulfill({ json: {} }))
  await openWith(page, request, 29)
  const places = () => strip(page).locator('button:visible').evaluateAll(all => all.map((el) => {
    const { x, y, width } = el.getBoundingClientRect()
    return [x, y, width]
  }))
  const before = await places()
  crash(1, 4)
  crash(26, 2)
  crash(27, 3)
  await expect(control(page)).toHaveAccessibleName(/^\+\d+ more projects, 5 unread$/)
  await expect(pill(page, 1).getByText('4', { exact: true })).toBeVisible()
  expect(await places()).toEqual(before)
})

test('the pills are at their place from the first frame that shows them', async ({ page, request }) => {
  await page.addInitScript(() => {
    const frames: string[] = []
    Object.assign(window, { frames_: frames })
    const look = () => {
      const el = document.querySelector('.project-strip')
      if (el && getComputedStyle(el).visibility === 'visible') {
        const seen = [...el.querySelectorAll('button')].filter(button => getComputedStyle(button).visibility === 'visible')
        frames.push(JSON.stringify(seen.map(button => { const { x, y, width } = button.getBoundingClientRect(); return [x, y, width] })))
      }
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  // The counts come long after the projects.
  await page.route('**/api/sessions/counts', async (route) => {
    await new Promise(resolve => setTimeout(resolve, 400))
    await route.fulfill({ json: Object.fromEntries(projects.map(({ name }, i) => [name, { active: i % 3, total: i }])) })
  })
  await openWith(page, request, 29)
  await page.waitForTimeout(500)
  const frames = await page.evaluate(() => (window as unknown as { frames_: string[] }).frames_)
  expect(frames.length).toBeGreaterThan(10)
  expect(new Set(frames).size).toBe(1)
})

test('the pills do not wait longer than a second for the counts', async ({ page, request }) => {
  await page.route('**/api/sessions/counts', () => {})
  await openWith(page, request, 4)
  await expect(pills(page)).toHaveCount(4)
  await expect(pill(page, 3)).toBeVisible()
})

test('a long press on a pill opens its menu and selects nothing', async ({ page, request }) => {
  await openWith(page, request, 12)
  const box = (await pill(page, 1).boundingBox())!
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 20, y: box.y + 15 }] })
  await page.waitForTimeout(450)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect(page.getByRole('menuitem', { name: 'Mark All Read' })).toBeVisible()
  await expect(pill(page, 0)).toHaveAttribute('data-active', 'true')
})
