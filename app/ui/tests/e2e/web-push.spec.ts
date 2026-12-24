import { createECDH } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test'
import {
  activeBoundSession,
  createFixtureProject,
  getWorkspaceState,
  requireEphemeralHome,
  waitForAppReady,
  type FixtureProject,
} from './helpers/workspace'
import { FakeSession, type Provider } from './helpers/chat'

// Web Push on the parts that headless Chromium has. It refuses notifications and has
// no connection to a push service, so the permission and the subscription are faked.
// `src/lib/__tests__/sw.test.ts` covers the push event of the service worker.

// The specs have no service worker types; the one worker call here needs this one.
declare const ExtendableEvent: typeof Event

const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 } },
}
// The server accepts this host but can never reach it: a DNS label has at most 63
// characters, so the name cannot exist and no push request can go out.
const UNREACHABLE = 'e2e'.repeat(22)
const PROVIDERS: Record<string, Provider> = { phone: 'codex', desktop: 'claude' }

let provisioned: FixtureProject[] = []
let sessions: FakeSession[] = []
test.afterEach(async () => {
  for (const session of sessions) session.dispose()
  sessions = []
  const all = provisioned
  provisioned = []
  await Promise.all(all.map((f) => f.dispose().catch(() => undefined)))
})

/** Load the page on this project. Without a choice it is on the first project of the
 *  list, which can belong to another worker and go away during the test. */
async function openProject(page: Page, name: string) {
  await page.goto('/api/health') // The same origin without the app, which saves its own choice.
  await page.evaluate((project) => localStorage.setItem('yaco-ui-state', JSON.stringify({ project })), name)
  await page.goto('/')
  await waitForAppReady(page)
}

/** Two projects: the app is on `here`, and the session is in `there`. */
async function seedElsewhere(page: Page, request: APIRequestContext, device: string) {
  const here = await createFixtureProject(request)
  provisioned.push(here)
  const there = await createFixtureProject(request)
  provisioned.push(there)
  const session = new FakeSession(there, PROVIDERS[device])
  sessions.push(session)
  await openProject(page, here.name)
  return { there, session }
}

const boundSession = async (page: Page, project: string) => {
  const state = await getWorkspaceState(page, project)
  return state ? activeBoundSession(state) : ''
}

/** Tap a notification: the event goes to the real worker, which finds the open page. */
async function tap(page: Page, context: BrowserContext, project: string, session: string) {
  await page.evaluate(async () => { await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready })
  const [worker] = context.serviceWorkers()
  await worker.evaluate((data) => {
    self.dispatchEvent(Object.assign(new ExtendableEvent('notificationclick'), { notification: { data, close() {} } }))
  }, { project, session })
}

async function fakePushService(page: Page, endpoint: string) {
  const p256dh = createECDH('prime256v1').generateKeys('base64url')
  await page.addInitScript(({ endpoint, p256dh }) => {
    Object.defineProperty(Notification, 'permission', { value: 'granted' })
    Notification.requestPermission = async () => 'granted'
    const read = () => {
      const key = localStorage.getItem('fake-push-key')
      if (!key) return null
      const bytes = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
      return {
        endpoint,
        options: { applicationServerKey: bytes.buffer },
        unsubscribe: async () => { localStorage.removeItem('fake-push-key'); return true },
        toJSON: () => ({ endpoint, keys: { p256dh, auth: 'A'.repeat(22) } }),
      }
    }
    PushManager.prototype.getSubscription = async () => read() as unknown as PushSubscription
    PushManager.prototype.subscribe = async (options) => {
      localStorage.setItem('fake-push-key', options!.applicationServerKey as string)
      return read() as unknown as PushSubscription
    }
  }, { endpoint, p256dh })
}

const savedEndpoints = () => {
  const file = join(requireEphemeralHome(), 'web-push.json')
  expect(statSync(file).mode & 0o777).toBe(0o600)
  return (JSON.parse(readFileSync(file, 'utf-8')).subscriptions as { endpoint: string }[]).map((s) => s.endpoint)
}

for (const [device, use] of Object.entries(DEVICES)) {
  test.describe(device, () => {
    test.use(use)

    test('the switch in the bell turns push on and off, and an open page reports what it shows', async ({ page, request }) => {
      const endpoint = `https://${UNREACHABLE}.push.apple.com/${device}-${Date.now()}`
      await fakePushService(page, endpoint)
      const { there, session } = await seedElsewhere(page, request, device)
      const bell = page.getByRole('button', { name: 'Notifications', exact: true })
      const toggle = page.getByRole('switch', { name: 'Push notifications on this device' })

      await bell.click()
      await expect(toggle).toHaveText('Off')
      const box = (await toggle.boundingBox())!
      expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width)
      await toggle.click()
      await expect(toggle).toHaveText('On')
      expect(savedEndpoints()).toContain(endpoint)

      await page.reload()
      await waitForAppReady(page)
      await bell.click()
      await expect(toggle).toHaveText('On')

      const report = page.waitForRequest((r) =>
        r.url().endsWith('/api/push/shown') && r.postData()!.includes(`session_blocked:${there.name}::${session.name}:`))
      session.setStatus('blocked', { blockReason: 'permission', spawnedBy: 'user:web' })
      expect((await report).postDataJSON().endpoint).toBe(endpoint)

      await toggle.click()
      await expect(toggle).toHaveText('Off')
      expect(savedEndpoints()).not.toContain(endpoint)
    })

    test('a cold start from a notification opens the session in another project', async ({ page, request }) => {
      const { there, session } = await seedElsewhere(page, request, device)
      await page.goto(`/?${new URLSearchParams({ project: there.name, session: session.name })}`)
      await waitForAppReady(page)
      await expect.poll(() => boundSession(page, there.name)).toBe(session.name)
      expect(new URL(page.url()).search).toBe('')
    })

    test('a tap with the app open moves the open page to the session', async ({ page, context, request }) => {
      const { there, session } = await seedElsewhere(page, request, device)
      await tap(page, context, there.name, session.name)
      await expect.poll(() => boundSession(page, there.name)).toBe(session.name)
    })

    test('a tap opens a session that is newer than the list of the open page', async ({ page, context, request }) => {
      const { there } = await seedElsewhere(page, request, device)
      await page.evaluate((project) => localStorage.setItem('yaco-ui-state', JSON.stringify({ project })), there.name)
      // The list stays old until the page is awake, as after a time in the background.
      let awake = false
      await page.route(/\/api\/sessions(\?|$)/, (route) => (awake ? route.continue() : route.fulfill({ json: [] })))
      const loaded = page.waitForResponse(/\/api\/sessions\?/)
      await page.reload()
      await waitForAppReady(page)
      await loaded
      const newer = new FakeSession(there, PROVIDERS[device])
      sessions.push(newer)
      await tap(page, context, there.name, newer.name)
      await page.waitForTimeout(500)
      expect(await boundSession(page, there.name)).toBe('')
      awake = true
      newer.setStatus('idle')
      await expect.poll(() => boundSession(page, there.name)).toBe(newer.name)
    })
  })
}

test.describe('iPhone browser', () => {
  test.use({
    ...DEVICES.phone,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  })

  test('the bell asks to add the app to the Home Screen first', async ({ page, request }) => {
    const here = await createFixtureProject(request)
    provisioned.push(here)
    await openProject(page, here.name)
    await page.getByRole('button', { name: 'Notifications', exact: true }).click()
    await expect(page.getByText('Add YACO to the Home Screen first')).toBeVisible()
    await expect(page.getByRole('switch', { name: /Push/ })).toHaveCount(0)
  })
})
