import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { channelsDir } from 'yaco-cli/core/paths'
import { setAsideIfDamaged } from '../set-aside'

const CHANNEL_IDS = ['wechat', 'whatsapp'] as const
type ChannelId = typeof CHANNEL_IDS[number]

type ChannelEnabledMap = Record<ChannelId, boolean>

function enabledFile(): string {
  return join(channelsDir(), 'enabled.json')
}

function allDisabled(): ChannelEnabledMap {
  return { wechat: false, whatsapp: false }
}

/** Each doubt means OFF: a channel starts a browser or a connection for the life of the process,
 * and a new machine or a test must not get one. */
export function readChannelEnabled(): ChannelEnabledMap {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(enabledFile(), 'utf-8'))
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      console.warn('[channels] failed to read enabled.json, treating all channels as off:', e)
    }
    return allDisabled()
  }

  const map = allDisabled()
  if (parsed && typeof parsed === 'object') {
    for (const id of CHANNEL_IDS) {
      map[id] = (parsed as Record<string, unknown>)[id] === true
    }
  }
  return map
}

export function isChannelEnabled(id: ChannelId): boolean {
  return readChannelEnabled()[id]
}

/** By a rename: half a file would read back as "all off". */
export function setChannelEnabled(id: ChannelId, enabled: boolean): ChannelEnabledMap {
  const next = { ...readChannelEnabled(), [id]: enabled }
  const path = enabledFile()
  const tmpPath = `${path}.${process.pid}.tmp`
  mkdirSync(channelsDir(), { recursive: true })
  setAsideIfDamaged(path)
  writeFileSync(tmpPath, `${JSON.stringify(next, null, 2)}\n`, { flush: true })
  renameSync(tmpPath, path)
  return next
}
