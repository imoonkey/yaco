import { readFileSync } from 'node:fs'
import { realpath, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { PACKAGE_ROOT } from '../package-root.js'
import { YACO_PATH } from './constants.js'

const MANIFEST = join(PACKAGE_ROOT, 'package.json')
/** The version of the code that runs. A later install changes the file, not this process. */
const RUNNING: string = JSON.parse(readFileSync(MANIFEST, 'utf8')).version

async function versionIn(manifest: string, name: string): Promise<string | null> {
  try {
    const found = JSON.parse(await readFile(manifest, 'utf8'))
    return found.name === name && typeof found.version === 'string' ? found.version : null
  } catch {
    return null
  }
}

/** The version of the package that the command `path` belongs to: npm links it to `bin/yaco.mjs`. */
async function yacoVersion(path: string): Promise<string | null> {
  const launcher = await realpath(path).catch(() => null)
  return launcher && versionIn(join(dirname(launcher), '..', 'package.json'), 'yaco-cli')
}

function isOlder(a: string, b: string): boolean {
  const [aBase, bBase] = [a, b].map((version) => version.split('-')[0])
  // A prerelease is older than its release.
  if (aBase === bBase && a.includes('-') !== b.includes('-')) return a.includes('-')
  return a.localeCompare(b, 'en', { numeric: true }) < 0
}

/** What the user must do when the running app and the installed programs are not of one
 *  release, or null. `yaco-cli` and `yaco-app` always have the same version. */
export async function versionNotice(yacoPath = YACO_PATH, running = RUNNING, manifest = MANIFEST): Promise<string | null> {
  const [installed, yaco] = await Promise.all([versionIn(manifest, 'yaco-app'), yacoVersion(yacoPath)])
  if (!installed) return null // An install runs now.
  if (installed !== running) return `The app still runs ${running}, and ${installed} is installed. Restart yaco-app.`
  if (!yaco || yaco === running) return null
  return isOlder(running, yaco)
    ? `The app (${running}) is older than yaco (${yaco}). Update yaco-app and restart it.`
    : `yaco (${yaco}) is older than the app (${running}). Update yaco-cli and run \`yaco install\`.`
}
