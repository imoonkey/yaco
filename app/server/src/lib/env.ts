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

/** 0.2.0 still read the settings here. The loss of one of these opens something: the port, or a
 * messaging channel for its next sender. */
const OPENS_WITHOUT = /^(YACO|WORKFLOW|WECHAT|WHATSAPP)_/
const OTHERS = /^(GROQ|VOICE|AUTOCOMPLETE)_/
const startFile = resolve('.env')
const isOwn = realpathSync('.') === realpathSync(PACKAGE_ROOT)
if (!isOwn && statSync(startFile, { throwIfNoEntry: false })?.isFile()) {
  const lost = Object.keys(parse(readFileSync(startFile))).filter(name => process.env[name] === undefined)
  const move = (names: string[]) => `[startup] ${startFile} is not read. Move ${names.join(', ')} to ${homeFile}`
  const needed = lost.filter(name => OPENS_WITHOUT.test(name))
  if (needed.length > 0) {
    console.error(`${move(needed)}, or start in another folder.`)
    process.exit(1)
  }
  const others = lost.filter(name => OTHERS.test(name))
  if (others.length > 0) console.warn(`${move(others)} if they are for yaco.`)
}

for (const name of ['YACO_UI_DIST', 'YACO_PATH', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME']) {
  const path = process.env[name]
  if (path?.includes('/')) process.env[name] = resolve(path)
}

/** Packages (puppeteer) and the programs that the server starts also look for a configuration in
 * the current folder. Not the folder of the package: an update deletes it below a running server. */
process.chdir('/')
