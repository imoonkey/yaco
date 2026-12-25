import { test, expect, type Page } from '@playwright/test'
import { activityPanel, createFixtureProject, runTag, selectProject, terminalText, waitForAppReady, type FixtureProject } from './helpers/workspace'

// The terminal on screen is drawn by WebGL, and by the DOM when WebGL is not there. Headless
// Chromium draws WebGL in software, so this proves the way back and not the look on a real GPU.

test.use({ viewport: { width: 1280, height: 800 } })

const active = (page: Page) => page.locator('[data-panel-leaf="terminal"] .yaco-terminal-xterm')
const rows = (page: Page) => active(page).locator('.xterm-rows')

type Seen = { contexts: WebGL2RenderingContext[]; timers: Set<number> }

/** Keeps each WebGL context of the page, also one whose canvas is gone, and the timers of the cursor (600 ms). */
const watch = (page: Page) => page.addInitScript(() => {
  const seen = { contexts: [] as unknown[], timers: new Set<number>() }
  Object.assign(window, { seen })
  const { getContext } = HTMLCanvasElement.prototype
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
    const context = Reflect.apply(getContext, this, args)
    if (args[0] === 'webgl2' && context && !seen.contexts.includes(context)) seen.contexts.push(context)
    return context
  } as typeof getContext
  const { setInterval, clearInterval } = window
  window.setInterval = ((handler: TimerHandler, ms?: number) => {
    const id = setInterval(handler, ms)
    if (ms === 600) seen.timers.add(id)
    return id
  }) as typeof window.setInterval
  window.clearInterval = id => { seen.timers.delete(id as number); clearInterval(id) }
})
const contexts = (page: Page, loses = false) => page.evaluate(loses => {
  const live = (window as unknown as { seen: Seen }).seen.contexts.filter(gl => !gl.isContextLost())
  if (loses) for (const gl of live) gl.getExtension('WEBGL_lose_context')!.loseContext()
  return live.length
}, loses)
const contextsMade = (page: Page) => page.evaluate(() => (window as unknown as { seen: Seen }).seen.contexts.length)
const cursorTimers = (page: Page) => page.evaluate(() => (window as unknown as { seen: Seen }).seen.timers.size)

/** The pixels of the terminal that differ from its background, from a picture of the page. */
async function ink(page: Page): Promise<number> {
  const picture = (await active(page).screenshot()).toString('base64')
  return page.evaluate(async picture => {
    const image = new Image()
    image.src = `data:image/png;base64,${picture}`
    await image.decode()
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height })
    const context = canvas.getContext('2d')!
    context.drawImage(image, 0, 0)
    const { data } = context.getImageData(0, 0, image.width, image.height)
    const end = data.length - 4
    let count = 0
    for (let i = 0; i < data.length; i += 4) if (Math.abs(data[i] - data[end]) > 40) count++
    return count
  }, picture)
}

let fixture: FixtureProject
const names: string[] = []

test.beforeEach(async ({ request }) => {
  fixture = await createFixtureProject(request)
  for (const n of [1, 2]) {
    const res = await request.post('/api/sessions/start', { data: { provider: 'shell', cwd: fixture.path, name: `gl${n}-${runTag()}` } })
    names.push(((await res.json()) as { name: string }).name)
  }
})
test.afterEach(async ({ request }) => {
  for (const name of names.splice(0)) await request.post(`/api/sessions/${encodeURIComponent(name)}/close`)
  await fixture.dispose()
})

async function show(page: Page, name: string) {
  await activityPanel(page).getByText(name, { exact: true }).first().click()
  await expect.poll(() => terminalText(active(page)), { timeout: 15_000 }).toMatch(/\S/)
}

async function open(page: Page) {
  await page.goto('/')
  await waitForAppReady(page)
  await selectProject(page, fixture.name)
  await show(page, names[0])
}

async function echo(page: Page, marker: string) {
  await active(page).click()
  await page.keyboard.type(`echo ${marker}\n`)
  await expect.poll(() => terminalText(active(page))).toContain(marker)
}

test('only the terminal on screen has a context, and a lost one never leaves it blank', async ({ page }) => {
  await watch(page)
  await open(page)
  await echo(page, 'PAINTED-'.repeat(6))
  const full = await ink(page)
  expect(full).toBeGreaterThan(500)
  await expect.poll(() => contexts(page)).toBe(1)
  await expect(rows(page)).toHaveCount(0)
  for (let i = 0; i < 5; i++) {
    const made = await contextsMade(page)
    await show(page, names[1])
    expect(await terminalText(active(page))).not.toContain('PAINTED')
    await show(page, names[0])
    await expect.poll(() => terminalText(active(page))).toContain('PAINTED')
    expect(await contextsMade(page), 'a new one for each switch').toBe(made + 2)
    expect(await ink(page), 'drawn again').toBeGreaterThan(full / 2)
    expect(await contexts(page)).toBe(1)
  }

  for (const marker of ['LOSS1', 'LOSS2', 'LOSS3']) {
    await echo(page, marker)
    expect(await contexts(page, true)).toBe(1)
    await expect(rows(page), 'before the 3 s of the addon').toContainText(marker, { timeout: 1_500 })
    await expect(rows(page), 'the cursor of a terminal with the focus').toHaveClass(/xterm-focus/)
    await echo(page, `${marker}after`)
    await expect(rows(page)).toContainText(`${marker}after`)
    await show(page, names[1])
    await show(page, names[0])
    await expect.poll(() => contexts(page)).toBe(1)
  }

  // tmux turns the blinking off until a program asks for it.
  await active(page).click()
  await page.keyboard.type("printf '\\033[5 q'\n")
  await expect.poll(() => cursorTimers(page)).toBe(1)
  expect(await contexts(page, true)).toBe(1)
  await page.waitForTimeout(1_300) // A timer that is left starts again within 600 ms.
  expect(await cursorTimers(page)).toBe(0)
})

test('a browser without WebGL shows the text', async ({ page }) => {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      return type === 'webgl2' ? null : Reflect.apply(getContext, this, [type, ...rest])
    } as typeof getContext
  })
  await open(page)
  await echo(page, 'NOWEBGL')
  expect(await ink(page)).toBeGreaterThan(100)
  await expect(rows(page)).toContainText('NOWEBGL')
  await expect(page.locator('.xterm-screen canvas')).toHaveCount(0)
})
