import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { FakeSession, type Provider } from './helpers/chat'
import {
  activityPanel, createFixtureProject, openFileViaSearch, selectProject, waitForAppReady, type FixtureProject,
} from './helpers/workspace'

// Dictation in the composer of Chat, with a fake capture and a stubbed voice API. The
// text must land in the draft of the session where the take began, and nowhere else.

const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 } },
} as const
type Device = keyof typeof DEVICES

const chat = (page: Page) => page.getByTestId('chat-view')
const composer = (page: Page) => chat(page).getByRole('textbox', { name: 'Message' })
const button = (page: Page, name: string) => chat(page).getByRole('button', { name, exact: true })
const tray = (page: Page) => page.getByLabel('Compose input')
const pageMic = (page: Page) => page.getByRole('button', { name: 'Start voice recording' })

interface VoiceStub {
  /** What the next transcriptions answer; null is a server failure. */
  answers: (string | null)[]
  calls: number
  /** While set, an answer waits for it. */
  hold: Promise<void> | null
}

async function stubVoice(page: Page, { available = true, denied = false } = {}): Promise<VoiceStub> {
  const stub: VoiceStub = { answers: [], calls: 0, hold: null }
  await page.route('**/api/voice/status', route => route.fulfill({
    json: {
      enabled: available,
      providers: { codex: { available: false }, groq: { available } },
      formatter: { available: false },
      maxUploadBytes: 20_000_000,
    },
  }))
  await page.route('**/api/voice/transcribe', async (route) => {
    const text = stub.answers[stub.calls++]
    await stub.hold
    await route.fulfill(text === null || text === undefined ? { status: 502, json: { error: 'Transcription failed. Try again.' } } : { json: { text } })
  })
  await page.addInitScript((deny) => {
    const w = window as unknown as { __YACO_FAKE_CAPTURE__?: () => Promise<unknown> }
    w.__YACO_FAKE_CAPTURE__ = () => deny
      ? Promise.reject(new DOMException('denied', 'NotAllowedError'))
      : Promise.resolve({ stop: async () => new Blob(['audio'], { type: 'audio/webm' }), release: async () => {} })
  }, denied)
  return stub
}

async function openSession(page: Page, name: string, device: Device): Promise<void> {
  if (device === 'phone') {
    const browse = page.getByRole('button', { name: 'Browse', exact: true })
    if (await browse.isVisible()) await browse.click()
  }
  await (device === 'phone' ? page : activityPanel(page)).getByText(name, { exact: true }).first().click()
}

async function openChat(page: Page, project: FixtureProject, session: string, device: Device): Promise<void> {
  await page.addInitScript(() => localStorage.setItem('yaco-agent-view', 'chat'))
  await page.goto('/')
  await waitForAppReady(page)
  await selectProject(page, project.name)
  await openSession(page, session, device)
  await expect(composer(page)).toBeEnabled()
}

test.describe.configure({ mode: 'parallel' })
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

for (const device of Object.keys(DEVICES) as Device[]) {
  for (const provider of ['claude', 'codex'] as Provider[]) {
    test.describe(`${device}, ${provider}`, () => {
      test.use(DEVICES[device])
      let project: FixtureProject
      let session: FakeSession
      let other: FakeSession | null

      test.beforeEach(async ({ request }) => {
        project = await createFixtureProject(request)
        session = new FakeSession(project, provider)
        other = null
      })
      test.afterEach(async () => {
        try { session?.dispose(); other?.dispose() } finally { await project.dispose() }
      })

      test('records into the draft at the caret, while the user types', async ({ page }) => {
        const voice = await stubVoice(page)
        voice.answers = ['the parser', 'today']
        await openChat(page, project, session.name, device)
        await composer(page).fill('fix now')
        await composer(page).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(3, 3))

        await button(page, 'Dictate').click()
        await expect(chat(page).getByRole('timer')).toBeVisible()
        await expect(composer(page)).toBeFocused() // A tap on the mic keeps the keyboard.
        await page.keyboard.type(' in')
        await button(page, 'Finish recording').click()
        await expect(composer(page)).toHaveValue('fix in the parser now')
        await expect(composer(page)).toBeFocused()

        // The caret is after the text, so the next take goes on from there.
        await button(page, 'Dictate').click()
        await button(page, 'Finish recording').click()
        await expect(composer(page)).toHaveValue('fix in the parser today now')
        await expect(tray(page)).toHaveCount(0)
        await expect(page.getByTestId('chat-sent')).toHaveCount(0)
      })

      test('a take without the keyboard does not open it', async ({ page }) => {
        const voice = await stubVoice(page)
        voice.answers = ['hello']
        await openChat(page, project, session.name, device)
        await composer(page).blur()
        await button(page, 'Dictate').click()
        await button(page, 'Finish recording').click()
        await expect(composer(page)).toHaveValue('hello')
        await expect(composer(page)).not.toBeFocused()
      })

      test('Cancel drops the take, also while it is transcribed', async ({ page }) => {
        const voice = await stubVoice(page)
        voice.answers = ['late']
        await openChat(page, project, session.name, device)
        await composer(page).fill('keep this')
        await button(page, 'Dictate').click()
        await button(page, 'Cancel recording').click()
        await expect(button(page, 'Dictate')).toBeVisible()
        expect(voice.calls).toBe(0)

        let release = () => {}
        voice.hold = new Promise<void>((resolve) => { release = resolve })
        await button(page, 'Dictate').click()
        await button(page, 'Finish recording').click()
        await expect.poll(() => voice.calls).toBe(1)
        await button(page, 'Cancel recording').click()
        const answered = page.waitForResponse('**/api/voice/transcribe')
        release()
        await answered
        await expect(button(page, 'Dictate')).toBeVisible()
        await expect(composer(page)).toHaveValue('keep this')
      })

      test('a failed transcription shows inline and can be retried', async ({ page }) => {
        const voice = await stubVoice(page)
        voice.answers = [null, 'second try', '']
        await openChat(page, project, session.name, device)
        await button(page, 'Dictate').click()
        await button(page, 'Finish recording').click()
        await expect(chat(page).getByRole('alert')).toContainText('Transcription failed')
        await button(page, 'Retry').click()
        await expect(composer(page)).toHaveValue('second try')
        await expect(chat(page).getByRole('alert')).toHaveCount(0)

        await button(page, 'Dictate').click()
        await button(page, 'Finish recording').click()
        await expect(chat(page).getByRole('alert')).toContainText('No speech detected.')
        await expect(button(page, 'Retry')).toHaveCount(0)
        await button(page, 'Dismiss voice error').click()
        await expect(chat(page).getByRole('alert')).toHaveCount(0)
      })

      test('a denied microphone shows inline', async ({ page }) => {
        await stubVoice(page, { denied: true })
        await openChat(page, project, session.name, device)
        await button(page, 'Dictate').click()
        await expect(chat(page).getByRole('alert')).toContainText('Microphone permission denied.')
        await expect(button(page, 'Retry')).toHaveCount(0)
        await expect(button(page, 'Dictate')).toBeVisible()
      })

      test('without voice there is no mic in the composer', async ({ page }) => {
        await stubVoice(page, { available: false })
        await openChat(page, project, session.name, device)
        await expect(button(page, 'Send')).toBeVisible()
        await expect(button(page, 'Dictate')).toHaveCount(0)
        if (device === 'phone') await expect(pageMic(page)).toHaveCount(0)
        else await expect(pageMic(page)).toBeDisabled()
      })

      test('a take stays with its session over a switch of session and of view', async ({ page }) => {
        other = new FakeSession(project, provider)
        const voice = await stubVoice(page)
        voice.answers = ['for the first', 'again for the first']
        await openChat(page, project, session.name, device)
        await button(page, 'Dictate').click()
        await expect(chat(page).getByRole('timer')).toBeVisible()

        await openSession(page, other.name, device)
        await expect(chat(page).getByText(`Recording for ${session.name}`)).toBeVisible()
        await button(page, 'Finish recording').click()
        await expect(button(page, 'Dictate')).toBeVisible()
        await expect(composer(page)).toHaveValue('')
        await openSession(page, session.name, device)
        await expect(composer(page)).toHaveValue('for the first')

        await button(page, 'Dictate').click()
        await page.getByRole('button', { name: 'Show terminal', exact: true }).click()
        await expect(chat(page)).toHaveCount(0)
        await page.getByRole('button', { name: 'Stop recording' }).click({ force: true }) // It pulses, so it is never "stable".
        await expect(pageMic(page)).toBeVisible()
        await expect(tray(page)).toHaveCount(0)
        await page.getByRole('button', { name: 'Show chat', exact: true }).click()
        await expect(composer(page)).toHaveValue('for the first again for the first')
      })

      test('a take and its text follow a rename of the session', async ({ page }) => {
        const voice = await stubVoice(page)
        voice.answers = ['for the renamed']
        await openChat(page, project, session.name, device)
        const before = session.name
        await button(page, 'Dictate').click()
        await expect(chat(page).getByRole('timer')).toBeVisible()

        session.rename(`${before}-new`)
        await openSession(page, `${before}-new`, device)
        await expect(chat(page).getByText('Recording', { exact: true })).toBeVisible()
        other = new FakeSession(project, provider)
        other.rename(before)
        await openSession(page, before, device)
        await expect(chat(page).getByText(`Recording for ${before}-new`)).toBeVisible()
        await button(page, 'Finish recording').click()
        await expect(button(page, 'Dictate')).toBeVisible()
        await expect(composer(page)).toHaveValue('')
        await openSession(page, `${before}-new`, device)
        await expect(composer(page)).toHaveValue('for the renamed')
      })

      test('a take goes on over a switch of project', async ({ page, request }) => {
        const second = await createFixtureProject(request)
        try {
          const voice = await stubVoice(page)
          voice.answers = ['not lost']
          await openChat(page, project, session.name, device)
          await button(page, 'Dictate').click()
          await expect(chat(page).getByRole('timer')).toBeVisible()
          const browse = page.getByRole('button', { name: 'Browse', exact: true })
          if (device === 'phone') await browse.click()
          await selectProject(page, second.name)
          await expect(chat(page)).toHaveCount(0)
          if (device === 'phone' && await browse.isVisible()) await browse.click()
          await selectProject(page, project.name)
          await openSession(page, session.name, device)
          await button(page, 'Finish recording').click()
          await expect(composer(page)).toHaveValue('not lost')
        } finally {
          await second.dispose()
        }
      })

      test('the other mics of a pane in Chat do the same; Terminal keeps the tray', async ({ page }) => {
        const voice = await stubVoice(page)
        voice.answers = ['by mic', 'by key', 'by tray']
        await openChat(page, project, session.name, device)
        await pageMic(page).click()
        await expect(tray(page)).toHaveCount(0)
        await button(page, 'Finish recording').click()
        await expect(composer(page)).toHaveValue('by mic')
        await page.keyboard.press('F5')
        await expect(chat(page).getByRole('timer')).toBeVisible()
        await page.keyboard.press('F5')
        await expect(composer(page)).toHaveValue('by mic by key')

        await page.getByRole('button', { name: 'Show terminal', exact: true }).click()
        await expect(page.locator('.yaco-terminal-xterm')).toBeVisible()
        await pageMic(page).click()
        await expect(tray(page)).toBeVisible()
        await page.getByRole('button', { name: 'Stop', exact: true }).click()
        await expect(tray(page)).toHaveValue('by tray')
      })
    })
  }
}

test.describe('tray', () => {
  test.use(DEVICES.desktop)
  test('a take for a terminal follows a rename of the session', async ({ page, request }) => {
    const project = await createFixtureProject(request)
    const session = new FakeSession(project, 'claude')
    try {
      const voice = await stubVoice(page)
      voice.answers = ['for the renamed']
      await openChat(page, project, session.name, 'desktop')
      await page.getByRole('button', { name: 'Show terminal', exact: true }).click()
      await pageMic(page).click()
      await expect(tray(page)).toBeVisible()

      const name = `${session.name}-new`
      session.rename(name)
      await expect(page.getByRole('button', { name: `Insert target: ${name}` })).toBeVisible({ timeout: 15_000 })
      await page.getByRole('button', { name: 'Stop', exact: true }).click()
      await expect(tray(page)).toHaveValue('for the renamed')
      await page.getByRole('button', { name: 'Insert', exact: true }).click()
      await expect(tray(page)).toHaveCount(0)
    } finally {
      session.dispose()
      await project.dispose()
    }
  })
})

test.describe('editor', () => {
  test.use(DEVICES.desktop)
  test('keeps the tray, and the text of a chat take is not in it', async ({ page, request }) => {
    const project = await createFixtureProject(request, { files: { 'notes.txt': 'body\n' } })
    const session = new FakeSession(project, 'claude')
    try {
      const voice = await stubVoice(page)
      voice.answers = ['for the chat', 'for the file']
      await openChat(page, project, session.name, 'desktop')
      await button(page, 'Dictate').click()
      await button(page, 'Finish recording').click()
      await expect(composer(page)).toHaveValue('for the chat')
      await openFileViaSearch(page, 'notes.txt')
      await pageMic(page).click()
      await expect(tray(page)).toHaveValue('')
      await page.getByRole('button', { name: 'Stop', exact: true }).click()
      await expect(tray(page)).toHaveValue('for the file')
    } finally {
      session.dispose()
      await project.dispose()
    }
  })
})
