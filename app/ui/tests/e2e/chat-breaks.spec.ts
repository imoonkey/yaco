import { test, expect } from '@playwright/test'
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { ephemeralYacoHome } from './helpers/cleanup'
import { DEVICES, FakeSession, openChat, type Device, type Provider } from './helpers/chat'
import { createFixtureProject, type FixtureProject } from './helpers/workspace'

// The network goes while a message is on its way: it is in the log once, and not in the draft too.

test.describe.configure({ mode: 'parallel' })
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

/** A network between the page and the server. */
class Network {
  private readonly pairs = new Set<Socket[]>()
  private isDown = false
  private hasHeld = false
  /** The server has answered a message, and the page does not get the answer. */
  readonly answered = Promise.withResolvers<void>()
  private readonly server: Server

  constructor(target: string) {
    this.server = createServer((page) => {
      if (this.isDown) return void page.destroy()
      const pair = [page, connect(Number(new URL(target).port), '127.0.0.1')]
      this.pairs.add(pair)
      const end = () => { for (const socket of pair) socket.destroy(); this.pairs.delete(pair) }
      const [, server] = pair as [Socket, Socket]
      for (const socket of pair) socket.on('error', end).on('close', end)
      let holdsSend = false
      page.on('data', (data: Buffer) => {
        holdsSend ||= !this.hasHeld && data.includes('/send HTTP')
        server.write(data)
      })
      server.on('data', (data: Buffer) => {
        if (!holdsSend) return page.write(data)
        this.hasHeld = true
        this.answered.resolve()
      })
    })
  }

  async open(): Promise<string> {
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  /** Each connection dies. */
  drop({ stays = false } = {}): void {
    this.isDown = stays
    for (const pair of [...this.pairs]) for (const socket of pair) socket.destroy()
  }
  back(): void { this.isDown = false }
  close(): void { this.drop(); this.server.close() }
}

for (const device of Object.keys(DEVICES) as Device[]) {
  for (const provider of ['claude', 'codex'] as Provider[]) {
    test.describe(`${device}, ${provider}`, () => {
      let project: FixtureProject
      let session: FakeSession
      let network: Network
      test.beforeEach(async ({ request, baseURL }) => {
        project = await createFixtureProject(request)
        session = new FakeSession(project, provider)
        network = new Network(baseURL!)
      })
      test.afterEach(async () => {
        network?.close()
        try { session?.dispose() } finally { await project?.dispose() }
      })

      for (const [what, stays] of [['dies and is back at once', false], ['is away for a moment', true]] as const) {
        test(`the network ${what} during a send`, async ({ browser }) => {
          const page = await browser.newPage({ ...DEVICES[device], baseURL: await network.open() })
          await openChat(page, project, session, device)
          const composer = page.getByRole('textbox', { name: 'Message' })
          await composer.fill('List the files')
          await page.getByRole('button', { name: 'Send' }).click()
          await network.answered.promise
          network.drop({ stays })
          if (stays) {
            await expect(page.getByText('Reconnecting…')).toBeVisible()
            network.back()
          }
          await expect(page.getByTestId('chat-sent')).toHaveCount(0, { timeout: 15_000 })
          await expect(page.getByTestId('chat-scroller').getByText('List the files', { exact: true })).toHaveCount(1)
          await expect(composer).toHaveValue('')
          await expect(page.getByRole('alert')).toHaveCount(0)
          await page.close()
        })
      }
    })
  }
}
