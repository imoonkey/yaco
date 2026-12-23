/** The push identity of this server and the devices that subscribed to it: one
 *  private file, `${YACO_HOME}/web-push.json`, mode 0600. This process is its only
 *  writer, so it is read once and then kept in memory.
 *
 *  The key pair is made once. A subscription is bound to it, so a file that cannot
 *  be read is an error to repair, never a reason to make new keys. */

import { createECDH } from 'node:crypto'
import { chmod, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { generateVAPIDKeys, type VapidKeys } from 'web-push'
import { decodeKey, parseSubscription, type PushSubscription } from './subscription'

/** One user has a few devices; the cap only bounds the file and the fan-out. */
export const MAX_SUBSCRIPTIONS = 20

interface PushState {
  vapid: VapidKeys
  /** Oldest first. */
  subscriptions: PushSubscription[]
}

function isKeyPair({ publicKey, privateKey }: Partial<VapidKeys>): boolean {
  const secret = decodeKey(privateKey)
  if (secret?.length !== 32) return false
  try {
    const ecdh = createECDH('prime256v1')
    ecdh.setPrivateKey(secret)
    return ecdh.getPublicKey('base64url') === publicKey
  } catch {
    return false // not in the range of the curve
  }
}

function isPushState(value: unknown): value is PushState {
  const state = value as Partial<PushState> | null
  return isKeyPair(state?.vapid ?? {})
    && Array.isArray(state?.subscriptions)
    && state.subscriptions.every((s) => parseSubscription(s) !== null)
}

async function readState(file: string): Promise<PushState | null> {
  let raw: string
  try {
    await chmod(file, 0o600) // a restored copy can be readable by others
    raw = await readFile(file, 'utf-8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
  // A JSON.parse message quotes the text, and this text holds the private key.
  let parsed: unknown = null
  try { parsed = JSON.parse(raw) } catch { /* reported below */ }
  if (!isPushState(parsed)) throw new Error(`${file} is not a valid push state file`)
  return parsed
}

export class PushStore {
  private readonly file: string
  private state: PushState | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(file: string) {
    this.file = file
  }

  /** The key pair, made and saved on first use. */
  vapidKeys(): Promise<VapidKeys> {
    return this.serialize(async () => {
      const state = await this.load()
      if (state) return state.vapid
      const vapid = generateVAPIDKeys()
      await this.save({ vapid, subscriptions: [] })
      return vapid
    })
  }

  subscriptions(): Promise<readonly PushSubscription[]> {
    return this.serialize(async () => (await this.load())?.subscriptions ?? [])
  }

  /** Add a device, or refresh the keys of a known one. */
  add(subscription: PushSubscription): Promise<void> {
    return this.serialize(async () => {
      const state = await this.load()
      const others = (state?.subscriptions ?? []).filter((s) => s.endpoint !== subscription.endpoint)
      await this.save({
        vapid: state?.vapid ?? generateVAPIDKeys(),
        subscriptions: [...others, subscription].slice(-MAX_SUBSCRIPTIONS),
      })
    })
  }

  remove(endpoint: string): Promise<void> {
    return this.serialize(async () => {
      const state = await this.load()
      if (!state?.subscriptions.some((s) => s.endpoint === endpoint)) return
      await this.save({ ...state, subscriptions: state.subscriptions.filter((s) => s.endpoint !== endpoint) })
    })
  }

  private async load(): Promise<PushState | null> {
    this.state ??= await readState(this.file)
    return this.state
  }

  private async save(state: PushState): Promise<void> {
    const tmp = `${this.file}.tmp`
    // `mode` applies only to a file that this call makes, so none may be there.
    await rm(tmp, { force: true })
    await writeFile(tmp, JSON.stringify(state, null, 2), { mode: 0o600, flag: 'wx', flush: true })
    await rename(tmp, this.file)
    this.state = state
  }

  private serialize<T>(run: () => Promise<T>): Promise<T> {
    const result = this.queue.then(run)
    this.queue = result.catch(() => {})
    return result
  }
}
