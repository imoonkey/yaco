/** Exercises the absent-optional-dependency path for real: a resolve hook makes
 *  `whatsapp-web.js` unresolvable exactly as an install without it would, then
 *  the channel is started through its ordinary entry point.
 *
 *  Runs as a child process (see lazy-load.test.ts) — the hook is process-wide,
 *  and stderr has to be attributable to this one call. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { mock } from 'node:test'
import { channelScopeDir } from 'yaco-cli/core/paths'

let asked = 0

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'whatsapp-web.js') {
      asked += 1
      const err: NodeJS.ErrnoException = new Error(`Cannot find package '${specifier}'`)
      err.code = 'ERR_MODULE_NOT_FOUND'
      throw err
    }
    return nextResolve(specifier, context)
  },
})

const { initWhatsApp, getLoginState, isInitialized } = await import('../index.js')

const profile = join(channelScopeDir('whatsapp'), 'session', 'session')
mkdirSync(profile, { recursive: true })
writeFileSync(join(profile, 'login'), 'keep')

mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
await initWhatsApp()
mock.timers.tick(3 * 60 * 60_000)
await new Promise((resolve) => setImmediate(resolve))

console.log(JSON.stringify({
  login: getLoginState(),
  initialized: isInitialized(),
  asked,
  savedLogin: readFileSync(join(profile, 'login'), 'utf8'),
}))
process.exit(0)
