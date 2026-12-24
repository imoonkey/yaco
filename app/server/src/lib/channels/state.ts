import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { channelScopeDir } from 'yaco-cli/core/paths'
import { withKeyedLock } from '../keyed-lock'

export interface Binding {
  project: string
  session: string
  boundAt: string
}

/** `active` gets the plain text; replies come from every session. */
export interface ConversationBindings {
  sessions: Binding[]
  active: string | null
}

type BindingFile = Record<string, ConversationBindings>

/** The writes run one after the other. */
export function createBindingStore(scope: string) {
  const scopeDir = channelScopeDir(scope)
  const stateFile = join(scopeDir, 'state.json')
  let cache: BindingFile | null = null

  async function load(): Promise<BindingFile> {
    if (cache) return cache
    if (!existsSync(stateFile)) {
      cache = {}
      return cache
    }
    try {
      const raw = await readFile(stateFile, 'utf-8')
      const parsed = JSON.parse(raw) as BindingFile
      cache = parsed && typeof parsed === 'object' ? parsed : {}
    } catch (e) {
      console.warn(`[${scope}-state] failed to read state file, starting empty:`, e)
      cache = {}
    }
    return cache
  }

  function persist(): Promise<void> {
    // The caller of a failed write gets its error; the next write still runs.
    return withKeyedLock(stateFile, async () => {
      await mkdir(scopeDir, { recursive: true })
      await writeFile(stateFile, JSON.stringify(cache, null, 2), 'utf-8')
    })
  }

  return {
    async getActive(conversationId: string): Promise<Binding | undefined> {
      const conv = (await load())[conversationId]
      if (!conv || !conv.active) return undefined
      return conv.sessions.find(s => s.session === conv.active)
    },

    async listSessions(conversationId: string): Promise<Binding[]> {
      return (await load())[conversationId]?.sessions ?? []
    },

    /** Also makes it the active one. */
    async addSession(conversationId: string, binding: Binding): Promise<void> {
      const state = await load()
      const conv = state[conversationId] ?? { sessions: [], active: null }
      conv.sessions = conv.sessions.filter(s => s.session !== binding.session)
      conv.sessions.push(binding)
      conv.active = binding.session
      state[conversationId] = conv
      await persist()
    },

    /** False when it is not subscribed. */
    async setActive(conversationId: string, session: string): Promise<boolean> {
      const state = await load()
      const conv = state[conversationId]
      if (!conv || !conv.sessions.some(s => s.session === session)) return false
      conv.active = session
      await persist()
      return true
    },

    /** The newest of the others becomes active. Undefined when it was not subscribed. */
    async removeSession(conversationId: string, session: string): Promise<Binding | undefined> {
      const state = await load()
      const conv = state[conversationId]
      if (!conv) return undefined
      const idx = conv.sessions.findIndex(s => s.session === session)
      if (idx < 0) return undefined
      const [removed] = conv.sessions.splice(idx, 1)
      if (conv.active === session) {
        conv.active = conv.sessions.at(-1)?.session ?? null
      }
      if (conv.sessions.length === 0) delete state[conversationId]
      await persist()
      return removed
    },

    async clearAll(conversationId: string): Promise<void> {
      const state = await load()
      if (!(conversationId in state)) return
      delete state[conversationId]
      await persist()
    },
  }
}

export type BindingStore = ReturnType<typeof createBindingStore>
