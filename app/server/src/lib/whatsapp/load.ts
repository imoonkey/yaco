/** Optional: its puppeteer brings a Chromium of 626 MB. No other file may import
 * 'whatsapp-web.js' for its value, or each start loads it; `import type` is safe. */

export type WwebModule = typeof import('whatsapp-web.js')

export const WHATSAPP_MISSING_DEPENDENCY =
  'whatsapp-web.js is not installed (it is an optional dependency). Install it with ' +
  '`npm install --workspace app/server whatsapp-web.js`, then fetch the browser it needs ' +
  'with `npx puppeteer browsers install chrome`.'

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
