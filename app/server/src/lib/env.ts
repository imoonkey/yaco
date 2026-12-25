/** The settings of the server, imported before all that reads them. Never from the folder in which
 * it starts: that can be a repository of somebody else, and `YACO_PATH` names a program.
 * -> See: doc/main/app/security.md */
import { config, parse } from 'dotenv'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { getYacoHome } from 'yaco-cli/core/paths'
import { PACKAGE_ROOT } from '../package-root.js'

config({ path: join(PACKAGE_ROOT, '.env'), quiet: true }) // A clone; it can name YACO_HOME.
if (process.env.YACO_HOME) process.env.YACO_HOME = resolve(process.env.YACO_HOME)
const homeFile = join(getYacoHome(), '.env')
config({ path: homeFile, quiet: true })

/** Without this error, a YACO_LISTEN_ADDRESS that 0.2.0 still read here would be lost, and the
 * port open to the network. */
const startFile = resolve('.env')
const isOwn = realpathSync('.') === realpathSync(PACKAGE_ROOT)
if (!isOwn && statSync(startFile, { throwIfNoEntry: false })?.isFile()) {
  const lost = Object.keys(parse(readFileSync(startFile)))
    .filter(name => /^(YACO|WORKFLOW)_/.test(name) && process.env[name] === undefined)
  if (lost.length > 0) {
    console.error(`[startup] ${startFile} is not read. Move ${lost.join(', ')} to ${homeFile}, or start in another folder.`)
    process.exit(1)
  }
}

/** Packages (puppeteer) and the programs that the server starts also look for a configuration in
 * the current folder. Not the folder of the package: an update deletes it below a running server. */
process.chdir(homedir())
