import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'

const root = await mkdtemp(join(tmpdir(), 'browse-'))
const home = join(root, 'user')
vi.mock('os', async (original) => ({ ...await original<typeof import('os')>(), homedir: () => `${home}/` }))

const { browseRoutes } = await import('../browse')
const browse = (prefix: string) => browseRoutes.request(`/?prefix=${encodeURIComponent(prefix)}`)

beforeAll(async () => {
  await mkdir(join(home, 'code/repo/.git'), { recursive: true })
  await mkdir(join(root, 'user2/private'), { recursive: true })
})
afterAll(() => rm(root, { recursive: true, force: true }))

describe('GET /browse', () => {
  it.each(['~', '~/', home])('lists the home folder for %s', async (prefix) => {
    expect(await (await browse(prefix)).json()).toEqual({ entries: [{ name: 'code', path: join(home, 'code'), isGit: false }] })
  })

  it('lists a folder below it', async () => {
    expect(await (await browse('~/code')).json()).toEqual({ entries: [{ name: 'repo', path: join(home, 'code/repo'), isGit: true }] })
  })

  it.each([`${home}2`, '~2', '~/..', '/'])('refuses %s', async (prefix) => {
    expect((await browse(prefix)).status).toBe(400)
  })
})
