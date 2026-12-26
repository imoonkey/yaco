import { test, expect, type BrowserContext } from './helpers/test'
import { waitForAppReady } from './helpers/workspace'

const item = {
  generation: 'g-1', type: 'session_blocked', tier: 'action', group: 'needs-you',
  subject: { kind: 'session', project: 'boats', sessionName: 'painter' },
  title: 'Needs approval', message: 'Paint **two** boats?', tsMs: 1, count: 1, interrupt: true,
}

async function readAloud(context: BrowserContext): Promise<string[]> {
  const spoken: string[] = []
  await context.addInitScript(() => localStorage.setItem('yaco.voiceReadback', '1'))
  await context.routeWebSocket('**/ws/notifications', () => {}) // A feed of the server would replace the item.
  await context.route('**/api/attention/feed*', route => route.fulfill({ json: { needsYou: [item] } }))
  await context.route('**/api/voice/speak', route => {
    spoken.push(route.request().postData() ?? '')
    return route.fulfill({ status: 502, json: { error: 'down', spoken: 'Paint two boats?' } })
  })
  return spoken
}

test('two windows read a notice once, say once that the voice is another, and go off together', async ({ context }) => {
  const spoken = await readAloud(context)
  const windows = [await context.newPage(), await context.newPage()]
  await Promise.all(windows.map(page => page.goto('/')))
  await Promise.all(windows.map(waitForAppReady))

  const told = () => Promise.all(windows.map(page => page.getByText('The voice of your browser reads instead.').count()))
  await expect.poll(async () => (await told()).reduce((a, b) => a + b)).toBe(1)
  await windows[0].waitForTimeout(1500) // The other window would have read it by now.
  expect(spoken).toHaveLength(1)

  const toggles = windows.map(page => page.getByRole('button', { name: 'Read notifications aloud' }))
  await expect(toggles[1]).toHaveAttribute('aria-pressed', 'true')
  await toggles[0].click()
  await expect(toggles[1]).toHaveAttribute('aria-pressed', 'false')
})
