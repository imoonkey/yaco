/** esbuild does not rewrite `import.meta.url`, so this module must stay one level below the
 * package root in both layouts: `src/` and `dist/yaco-app.mjs`. */
import { fileURLToPath } from 'node:url'

export const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url))
