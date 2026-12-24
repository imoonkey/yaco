import { accessSync, chmodSync, constants, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

function nodePtyDir(): string {
  return dirname(fileURLToPath(import.meta.resolve('node-pty/package.json')))
}

/** Make the `spawn-helper` of node-pty executable. node-pty runs it on macOS, its npm
 *  package has it without the executable bit, and without that bit each terminal
 *  fails with `posix_spawnp failed`. */
export function makeSpawnHelperExecutable(dir = nodePtyDir()): void {
  for (const sub of ['build/Release', `prebuilds/${process.platform}-${process.arch}`]) {
    const helper = join(dir, sub, 'spawn-helper')
    if (!existsSync(helper)) continue
    try {
      accessSync(helper, constants.X_OK)
    } catch {
      try {
        chmodSync(helper, 0o755)
      } catch (err) {
        console.error(`[startup] terminals cannot start: run \`chmod 755 ${helper}\` as its owner:`, err)
      }
    }
  }
}
