/** An optional peer that npm does not install: its puppeteer brings a Chrome of 626 MB. No other
 * file may import 'whatsapp-web.js' for its value; `import type` is safe. */
import { resolve, sep } from 'node:path'
import { PACKAGE_ROOT } from '../../package-root'

export type WwebModule = typeof import('whatsapp-web.js')

export const WHATSAPP_MISSING_DEPENDENCY =
  `WhatsApp is not installed. To get it, run: ${installCommand(PACKAGE_ROOT)}`

/** npm 12 downloads the Chrome only with permission: a flag for a global install, a command of its
 * own in a clone. There the package goes to `app/node_modules`, because each `npm install` in the
 * root removes what the lockfile does not have. */
export function installCommand(packageRoot: string): string {
  if (packageRoot.includes(`${sep}node_modules${sep}`)) {
    return 'npm install -g --allow-scripts=puppeteer whatsapp-web.js@1'
  }
  const app = resolve(packageRoot, '..')
  return `npm install --prefix ${shellQuote(app)} --no-save --install-strategy=shallow whatsapp-web.js@1`
    + ` && npx --prefix ${shellQuote(`${app}/node_modules/whatsapp-web.js`)} puppeteer browsers install chrome`
}

function shellQuote(path: string): string {
  return `'${path.replaceAll("'", `'\\''`)}'`
}

let cached: WwebModule | null = null

export async function loadWweb(): Promise<WwebModule> {
  if (cached) return cached
  try {
    // It is CommonJS with `export =`: the named exports that Node makes have no `LocalAuth` and no
    // `MessageMedia`, so only `default` is complete. The types do not know that.
    const ns = await import('whatsapp-web.js') as unknown as { default: WwebModule }
    cached = ns.default
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND') {
      throw new Error(WHATSAPP_MISSING_DEPENDENCY)
    }
    throw err
  }
  return cached
}
