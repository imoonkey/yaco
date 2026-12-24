import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { channelScopeDir } from 'yaco-cli/core/paths'

interface AuthFile {
  boundConversationId: string
  boundAt: string
}

/** A whitelist from the environment, else the first conversation binds the channel (TOFU). */
export function createAuthStore(scope: string, whitelistEnvKey: string) {
  const scopeDir = channelScopeDir(scope)
  const authFile = join(scopeDir, 'auth.json')

  const whitelist = (process.env[whitelistEnvKey] ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)

  let tofuBound: string | null = null
  let loadedOnce: Promise<void> | null = null

  async function loadTofuOnce(): Promise<void> {
    if (loadedOnce) return loadedOnce
    loadedOnce = (async () => {
      if (!existsSync(authFile)) return
      try {
        const raw = await readFile(authFile, 'utf-8')
        const parsed = JSON.parse(raw) as AuthFile
        if (parsed?.boundConversationId) tofuBound = parsed.boundConversationId
      } catch (e) {
        console.warn(`[${scope}-auth] failed to read auth file, will TOFU-bind on next message:`, e)
      }
    })()
    return loadedOnce
  }

  async function persistTofu(conversationId: string): Promise<void> {
    await mkdir(scopeDir, { recursive: true })
    const payload: AuthFile = { boundConversationId: conversationId, boundAt: new Date().toISOString() }
    await writeFile(authFile, JSON.stringify(payload, null, 2), 'utf-8')
  }

  return {
    async ensureLoaded(): Promise<void> {
      await loadTofuOnce()
    },

    /** 'deny' gets no answer. */
    async authorize(conversationId: string): Promise<'allow' | 'deny'> {
      if (whitelist.length > 0) {
        return whitelist.includes(conversationId) ? 'allow' : 'deny'
      }
      await loadTofuOnce()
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
