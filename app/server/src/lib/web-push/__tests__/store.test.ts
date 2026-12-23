import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_SUBSCRIPTIONS, PushStore } from '../store'

const device = (n: number) => ({ endpoint: `https://fcm.googleapis.com/${n}`, keys: { p256dh: 'p', auth: `a${n}` } })

let dir: string
let file: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'web-push-store-'))
  file = join(dir, 'web-push.json')
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('PushStore', () => {
  it('makes one key pair and keeps it across restarts and concurrent first use', async () => {
    const store = new PushStore(file)
    const [a, b] = await Promise.all([store.vapidKeys(), store.vapidKeys()])
    expect(b).toEqual(a)
    await store.add(device(1))
    expect(await new PushStore(file).vapidKeys()).toEqual(a)
    expect(await new PushStore(file).subscriptions()).toEqual([device(1)])
  })

  it('keeps the file private to the user on every write', async () => {
    const store = new PushStore(file)
    await store.vapidKeys()
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    await store.add(device(1))
    expect((await stat(file)).mode & 0o777).toBe(0o600)
  })

  it('reading the subscriptions makes no file', async () => {
    expect(await new PushStore(file).subscriptions()).toEqual([])
    await expect(stat(file)).rejects.toThrow()
  })

  it('a second add of an endpoint replaces it, and remove deletes only that one', async () => {
    const store = new PushStore(file)
    await Promise.all([store.add(device(1)), store.add(device(2))])
    await store.add({ ...device(1), keys: { p256dh: 'p', auth: 'new' } })
    expect((await store.subscriptions()).map((s) => s.keys.auth)).toEqual(['a2', 'new'])
    await store.remove(device(1).endpoint)
    await store.remove('https://fcm.googleapis.com/unknown')
    expect(await new PushStore(file).subscriptions()).toEqual([device(2)])
  })

  it('drops the oldest device over the cap', async () => {
    const store = new PushStore(file)
    for (let n = 0; n <= MAX_SUBSCRIPTIONS; n++) await store.add(device(n))
    const kept = await store.subscriptions()
    expect(kept).toHaveLength(MAX_SUBSCRIPTIONS)
    expect(kept[0]).toEqual(device(1))
  })

  it.each(['{"vapid":{"privateKey":"SECRET"', '{"subscriptions":[]}', ''])(
    'an invalid file is an error that shows no content, and stays as it is: %s',
    async (content) => {
      await writeFile(file, content)
      const store = new PushStore(file)
      const error = await store.add(device(1)).then(() => null, (e: Error) => e)
      expect(error?.message).toBe(`${file} is not a valid push state file`)
      expect(await readFile(file, 'utf-8')).toBe(content)
    },
  )
})
