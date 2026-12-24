// Pre-boot cleanup for the isolated e2e server (run from the webServer command,
// once, before the server starts — web servers start before globalSetup).
//
// Reads YACO_HOME from the ENVIRONMENT (never a shell-interpolated path, so a
// quote/space in the path can't break `rm`) and refuses to touch anything that
// is not under the ephemeral e2e root. Wipes + recreates it for a clean slate.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'

const home = process.env.YACO_HOME
const root = join(tmpdir(), 'yaco-e2e-home')

if (!home || !(home === root || home.startsWith(root + '/'))) {
  console.error(`[e2e preclean] refusing: YACO_HOME is not under ${root} (got: ${home ?? '<unset>'})`)
  process.exit(1)
}

// The tmux server of an aborted run. By its socket path: never the default server.
const socket = join(`${home}-tmux`, `tmux-${userInfo().uid}`, 'default')
if (existsSync(socket)) spawnSync('tmux', ['-S', socket, 'kill-server'], { stdio: 'ignore' })

rmSync(home, { recursive: true, force: true })
mkdirSync(home, { recursive: true })

// The server's HOME (playwright.config.ts) holds nothing of the user's except their
// own tools: a launcher in ~/.local/bin can find its payload through $HOME. Its own
// HOME is this one already, so take the user's from the password database.
const serverHome = join(home, 'home')
mkdirSync(serverHome)
// The Chat reads the size of the context window from here.
mkdirSync(join(serverHome, '.claude'))
writeFileSync(join(serverHome, '.claude', 'settings.json'), JSON.stringify({ autoCompactWindow: 1_000_000 }))
const userTools = join(userInfo().homedir, '.local')
if (existsSync(userTools)) symlinkSync(userTools, join(serverHome, '.local'))

// Sessions inherit the environment of the tmux server, not of the client that makes them.
// Start it here, with the environment of the app: a spec that came first would give its own,
// and a session that the app starts would run the real provider with the login of the user.
const tmuxDir = `${home}-tmux`
mkdirSync(tmuxDir, { recursive: true, mode: 0o700 })
const started = spawnSync('tmux', ['start-server', ';', 'set-option', '-g', 'exit-empty', 'off'], {
  env: { ...process.env, TMUX_TMPDIR: tmuxDir }, stdio: 'inherit',
})
if (started.status !== 0) {
  console.error('[e2e preclean] could not start the isolated tmux server')
  process.exit(1)
}
