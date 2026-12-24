/** Where this package's own files live, for code that runs after it is installed.
 *
 *  This module is one level below the package root in both layouts: `src/package-root.ts`
 *  under `tsx`, and inlined into `dist/yaco-app.mjs` in an install. esbuild does not
 *  rewrite `import.meta.url`, so a path relative to any other source file would name
 *  another directory in the bundle. */
import { fileURLToPath } from 'node:url'

export const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url))
