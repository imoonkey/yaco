import { platform } from 'os'
import { discoverClipboardEnv } from './clipboard-env'
import { lsof, run } from './run'

type AgentStatus = 'ready' | 'empty' | 'invalid'

const PROBE_TIMEOUT_MS = 2_000
/** How long a check of the agent counts. The load of the keychain can ask the user, and
 *  has the same time, so there is one at a time. */
const REPAIR_REUSE_MS = 60_000

/** An agent that does not answer is of no use to a child, so it is `invalid` too. */
async function inspectAgent(socket: string | undefined): Promise<AgentStatus> {
  const { status } = await run('ssh-add', ['-l'], { env: { ...process.env, SSH_AUTH_SOCK: socket }, timeoutMs: PROBE_TIMEOUT_MS })
  if (status === 0) return 'ready'
  if (status === 1) return 'empty'
  return 'invalid'
}

/** The sockets of the ssh-agents of this user. */
async function listAgentSockets(): Promise<string[]> {
  const uid = process.getuid?.()
  if (uid === undefined) return []
  const pids = (await run('pgrep', ['-u', String(uid), 'ssh-agent'], { timeoutMs: PROBE_TIMEOUT_MS })).stdout.split('\n').filter(Boolean)
  if (pids.length === 0) return []
  const { stdout } = await lsof(['-a', '-U', '-p', pids.join(',')], PROBE_TIMEOUT_MS)
  const paths = stdout
    .split('\n')
    .slice(1)
    .map(line => line.trim().split(/\s+/).at(-1) ?? '')
    .filter(path => path.startsWith('/'))
  return [...new Set(paths)]
}

/** Point this process at a live ssh-agent that holds the keychain identities.
 *  Only macOS has a way to repair them. */
async function repairSshAgent(): Promise<void> {
  let status = await inspectAgent(process.env.SSH_AUTH_SOCK)

  if (status === 'invalid') {
    const sockets = await listAgentSockets()
    const statuses = await Promise.all(sockets.map(inspectAgent))
    const found = statuses.findIndex(s => s !== 'invalid')
    if (found === -1) return
    process.env.SSH_AUTH_SOCK = sockets[found]
    status = statuses[found]
  }

  if (status === 'empty') void run('ssh-add', ['--apple-load-keychain'], { timeoutMs: REPAIR_REUSE_MS })
}

let repair = Promise.resolve()
let repairedAt = -Infinity

export async function buildChildProcessEnv(): Promise<Record<string, string>> {
  if (platform() === 'darwin') {
    if (Date.now() - repairedAt >= REPAIR_REUSE_MS) {
      repairedAt = Date.now()
      repair = repairSshAgent()
    }
    await repair
  }

  const env = { ...process.env } as Record<string, string>
  // npm leaks `npm_config_*` into child env when launched via `npm run`.
  // nvm refuses to initialize when `npm_config_prefix` is set, so strip them
  // so user shells see a clean environment.
  for (const key of Object.keys(env)) {
    if (key.startsWith('npm_config_') || key === 'npm_package_name' || key.startsWith('npm_lifecycle_')) {
      delete env[key]
    }
  }

  for (const [k, v] of Object.entries(discoverClipboardEnv())) {
    if (v && !env[k]) env[k] = v
  }

  return env
}
