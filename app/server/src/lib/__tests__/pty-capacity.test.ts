import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  PtyCapacityError,
  assertCanSpawn,
  sweep,
  __resetForTests,
  PTY_SOFT_LIMIT,
  PTY_HARD_LIMIT,
  PTY_LOW_WATER,
} from '../pty-capacity'

describe('pty-capacity', () => {
  beforeEach(() => {
    __resetForTests()
  })

  it('assertCanSpawn passes when healthy', () => {
    expect(() => assertCanSpawn()).not.toThrow()
  })

  it('assertCanSpawn throws PtyCapacityError when degraded', async () => {
    await sweep({ sampler: async () => PTY_SOFT_LIMIT })
    expect(() => assertCanSpawn()).toThrow(PtyCapacityError)
  })

  it('sweep transitions healthy -> degraded at soft limit', async () => {
    const state = await sweep({ sampler: async () => PTY_SOFT_LIMIT })
    expect(state).toBe('degraded')
  })

  it('sweep stays healthy when actual is far from soft limit', async () => {
    const state = await sweep({ sampler: async () => 100 })
    expect(state).toBe('healthy')
  })

  it('sweep transitions to draining at hard limit and fires onDrain', async () => {
    let drained = false
    const state = await sweep({
      sampler: async () => PTY_HARD_LIMIT,
      onDrain: () => { drained = true },
    })
    expect(state).toBe('draining')
    expect(drained).toBe(true)
  })

  it('sweep returns to healthy only after two consecutive sub-low-water sweeps', async () => {
    expect(await sweep({ sampler: async () => PTY_SOFT_LIMIT })).toBe('degraded')

    expect(await sweep({ sampler: async () => PTY_LOW_WATER - 1 })).toBe('degraded') // one clean sweep

    expect(await sweep({ sampler: async () => PTY_LOW_WATER - 1 })).toBe('healthy')
  })

  it('sweep resets clean-sweep counter if pressure climbs again', async () => {
    await sweep({ sampler: async () => PTY_SOFT_LIMIT })
    await sweep({ sampler: async () => PTY_LOW_WATER - 1 })
    await sweep({ sampler: async () => PTY_LOW_WATER + 10 })
    expect(await sweep({ sampler: async () => PTY_LOW_WATER - 1 })).toBe('degraded') // counter was reset, only one clean
  })

  it('sweep steps down from draining to degraded once pressure eases', async () => {
    expect(await sweep({ sampler: async () => PTY_HARD_LIMIT })).toBe('draining')

    expect(await sweep({ sampler: async () => PTY_LOW_WATER - 1 })).toBe('degraded')
  })

  it('sweep keeps previous state when sampler returns null', async () => {
    expect(await sweep({ sampler: async () => PTY_SOFT_LIMIT })).toBe('degraded')

    const state = await sweep({ sampler: async () => null })
    expect(state).toBe('degraded')
  })

  it('sweep keeps previous state when lsof does not answer', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pty-capacity-'))
    writeFileSync(join(dir, 'lsof'), '#!/bin/sh\nexec sleep 9\n')
    chmodSync(join(dir, 'lsof'), 0o755)
    vi.stubEnv('PATH', `${dir}:${process.env.PATH}`)
    try {
      await sweep({ sampler: async () => PTY_SOFT_LIMIT })
      expect(await sweep({})).toBe('degraded')
    } finally {
      vi.unstubAllEnvs()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 8_000)

  it('a sampler that fails again and again is one line in the log', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const samples = [null, null, 100, null]
    for (const sample of samples) await sweep({ sampler: async () => sample })
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })
})
