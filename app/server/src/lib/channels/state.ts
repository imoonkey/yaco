import { readFile, writeFile, mkdir, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { channelScopeDir } from 'yaco-cli/core/paths'
import { withKeyedLock } from '../keyed-lock'
import { setAsideIfDamaged } from '../set-aside'

export interface Binding {
  project: string
  session: string
  boundAt: string
  /** `createdAt` of the session: another one can get its name. */
  startedAt?: string
  /** The conversation, which a resume starts again under the same name. */
  sessionId?: string
}

export interface ConversationBindings {
  sessions: Binding[]
  active: string | null
}

type BindingFile = Record<string, ConversationBindings>

export function createBindingStore(scope: string) {
  const scopeDir = channelScopeDir(scope)
  const stateFile = join(scopeDir, 'state.json')
  let cache: Promise<BindingFile> | null = null

  /** One read for all callers: each of them changes the same object. */
  const load = (): Promise<BindingFile> => cache ??= read().catch((e) => {
    cache = null
    throw e
  })

  async function read(): Promise<BindingFile> {
    setAsideIfDamaged(stateFile)
    try {
      const parsed = JSON.parse(await readFile(stateFile, 'utf-8')) as BindingFile
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw e // A write from an empty state would delete the bindings.
    }
  }

  function persist(): Promise<void> {
    return withKeyedLock(stateFile, async () => {
      await mkdir(scopeDir, { recursive: true })
      const tmp = `${stateFile}.tmp`
      await writeFile(tmp, JSON.stringify(await load(), null, 2), { flush: true })
      await rename(tmp, stateFile)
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

    async addSession(conversationId: string, binding: Binding): Promise<void> {
      const state = await load()
      const conv = state[conversationId] ?? { sessions: [], active: null }
      conv.sessions = conv.sessions.filter(s => s.session !== binding.session)
      conv.sessions.push(binding)
      conv.active = binding.session
      state[conversationId] = conv
      await persist()
    },

    async setActive(conversationId: string, session: string): Promise<boolean> {
      const state = await load()
      const conv = state[conversationId]
      if (!conv || !conv.sessions.some(s => s.session === session)) return false
      conv.active = session
      await persist()
      return true
    },

    /** `changes` can have another name for the session. */
    async updateSession(conversationId: string, session: string, changes: Partial<Binding>): Promise<void> {
      const conv = (await load())[conversationId]
      if (!conv) return
      const name = changes.session ?? session
      conv.sessions = conv.sessions
        .filter(s => s.session === session || s.session !== name)
        .map(s => s.session === session ? { ...s, ...changes } : s)
      if (conv.active === session) conv.active = name
      await persist()
    },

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
