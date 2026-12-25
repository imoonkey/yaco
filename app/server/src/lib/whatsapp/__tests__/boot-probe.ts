/** Boots the server the way `npm start` does and counts how often it asked for `whatsapp-web.js`.
 *  Counted at the resolver, so the result is the same with and without the package.
 *
 *  Runs as a child process (see lazy-load.test.ts): the vitest worker has already imported half
 *  the tree. */
import { registerHooks } from 'node:module'

let asked = 0
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'whatsapp-web.js') asked += 1
    return nextResolve(specifier, context)
  },
})

async function waitForServer(port: number): Promise<void> {
  const deadline = Date.now() + 15_000
  for (;;) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`)
      if (res.ok) return
    } catch { /* not listening yet */ }
    if (Date.now() > deadline) throw new Error(`server never answered on port ${port}`)
    await new Promise((r) => setTimeout(r, 100))
  }
}

const port = Number(process.env.WORKFLOW_PORT)

await import('../../../index.js')
await waitForServer(port)
// The static graph is complete once the entry module resolves; startRuntime()
// runs after it, in the listen callback, and is the only thing that could still
// reach initWhatsApp(). Give it room to get past the channel gate.
await new Promise((r) => setTimeout(r, 1500))

const afterBoot = asked

const { loadWweb, WHATSAPP_MISSING_DEPENDENCY } = await import('../load.js')
const wweb = await loadWweb().catch((err: Error) => {
  if (err.message !== WHATSAPP_MISSING_DEPENDENCY) throw err
})
if (wweb) for (const Constructor of [wweb.Client, wweb.LocalAuth, wweb.MessageMedia]) {
  if (typeof Constructor !== 'function') throw new Error('the package does not have what the channel uses')
}

console.log(JSON.stringify({ afterBoot, afterLoad: asked }))
process.exit(0)
