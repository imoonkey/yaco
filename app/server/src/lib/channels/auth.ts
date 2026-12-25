import { readFile, writeFile, mkdir, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { channelScopeDir } from 'yaco-cli/core/paths'

interface AuthFile {
  boundConversationId: string
  boundAt: string
}

export function createAuthStore(scope: string, whitelistEnvKey: string) {
  const scopeDir = channelScopeDir(scope)
  const authFile = join(scopeDir, 'auth.json')

  const whitelist = (process.env[whitelistEnvKey] ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)

  let tofuBound: string | null = null

  /** Only a missing file means that nobody is bound: with a damaged one, the next sender would
   * become the owner. */
  async function loadTofu(): Promise<void> {
    if (tofuBound) return
    let bound: unknown
    try {
      bound = (JSON.parse(await readFile(authFile, 'utf-8')) as AuthFile | null)?.boundConversationId
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
      throw new Error(`cannot read ${authFile}, repair or delete it: ${(e as Error).message}`, { cause: e })
    }
    if (typeof bound !== 'string' || !bound) throw new Error(`${authFile} names no conversation, repair or delete it`)
    tofuBound ??= bound
  }

  async function persistTofu(conversationId: string): Promise<void> {
    await mkdir(scopeDir, { recursive: true })
    const payload: AuthFile = { boundConversationId: conversationId, boundAt: new Date().toISOString() }
    // By a rename: half a file would lock the owner out.
    await writeFile(`${authFile}.tmp`, JSON.stringify(payload, null, 2), { flush: true })
    await rename(`${authFile}.tmp`, authFile)
  }

  return {
    ensureLoaded: loadTofu,

    async authorize(conversationId: string): Promise<'allow' | 'deny'> {
      if (whitelist.length > 0) {
        return whitelist.includes(conversationId) ? 'allow' : 'deny'
      }
      await loadTofu()
      if (!tofuBound) {
        // Before the await, so that two first messages cannot both pass.
        tofuBound = conversationId
        try {
          await persistTofu(conversationId)
        } catch (e) {
          tofuBound = null // Only a binding on disk is a binding: the next message tries again.
          throw e
        }
        console.log(`[${scope}-auth] TOFU-bound to conversationId ${conversationId}`)
        return 'allow'
      }
      return tofuBound === conversationId ? 'allow' : 'deny'
    },

    getAuthSnapshot(): { mode: 'whitelist' | 'tofu', whitelist: string[], tofuBound: string | null } {
      return {
        mode: whitelist.length > 0 ? 'whitelist' : 'tofu',
        whitelist: [...whitelist],
        tofuBound,
      }
    },
  }
}
