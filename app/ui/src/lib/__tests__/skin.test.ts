// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import type { Skin } from '../../skins'

const colors: Skin['light'] = ['#fff', '#eee', '#000', '#00f']
const skin = (id: string, load: Skin['load']): Skin => ({ id, name: id, light: colors, dark: colors, load })
const css = (text: string) => async () => ({ default: text })
const root = document.documentElement
const styleText = () => document.getElementById('yaco-skin')?.textContent
const fresh = () => import('../skin')

function runFirstPaintScript(): void {
  const html = readFileSync('index.html', 'utf8')
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, text]) => text)
  new Function(scripts.find(text => text.includes('yaco-skin'))!)()
}

beforeEach(() => {
  vi.resetModules()
  document.head.innerHTML = '<meta name="theme-color" content="">'
})
afterEach(() => {
  localStorage.clear()
  delete root.dataset.skin
  delete root.dataset.theme
  root.removeAttribute('style')
})

it('applies a picked theme at once, and before the first paint of the next page', async () => {
  const { setSkin } = await fresh()
  await setSkin('a', [skin('a', css(':root { --sol-bg: #123456 }'))])
  expect([root.dataset.skin, styleText()]).toEqual(['a', ':root { --sol-bg: #123456 }'])
  expect(document.querySelector('meta')!.content).toBe('#123456')

  document.getElementById('yaco-skin')!.remove()
  delete root.dataset.skin
  document.querySelector('meta')!.content = ''
  runFirstPaintScript()
  expect([root.dataset.skin, styleText()]).toEqual(['a', ':root { --sol-bg: #123456 }'])
  expect(document.querySelector('meta')!.content).toBe('#123456')
})

it('goes back to Solarized without a rest', async () => {
  const { setSkin, getSkin } = await fresh()
  await setSkin('a', [skin('a', css('x'))])
  await setSkin(null)
  expect([getSkin(), root.dataset.skin, styleText(), localStorage.getItem('yaco-skin')]).toEqual([null, undefined, undefined, null])
})

it('falls back to Solarized when the saved theme does not exist any more', async () => {
  localStorage.setItem('yaco-skin', JSON.stringify({ id: 'gone', css: 'x' }))
  runFirstPaintScript()
  const { refreshSkin } = await fresh()
  refreshSkin([])
  expect([root.dataset.skin, styleText(), localStorage.getItem('yaco-skin')]).toEqual([undefined, undefined, null])
})

it('ignores an entry that it cannot read', async () => {
  localStorage.setItem('yaco-skin', '{')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  runFirstPaintScript()
  expect((await fresh()).getSkin()).toBeNull()
  expect(root.dataset.skin).toBeUndefined()
  warn.mockRestore()
})

it('takes the CSS of a new build after the start', async () => {
  localStorage.setItem('yaco-skin', JSON.stringify({ id: 'a', css: 'old' }))
  const { refreshSkin } = await fresh()
  refreshSkin([skin('a', css('new'))])
  await vi.waitFor(() => expect(styleText()).toBe('new'))
  expect(JSON.parse(localStorage.getItem('yaco-skin')!).css).toBe('new')
})

it('keeps the last pick when an earlier one loads later', async () => {
  const { setSkin, getSkin } = await fresh()
  let finish = (_: { default: string }) => {}
  const slow = skin('slow', () => new Promise(resolve => { finish = resolve }))
  const first = setSkin('slow', [slow])
  await setSkin('fast', [skin('fast', css('fast'))])
  finish({ default: 'slow' })
  await first
  expect([getSkin(), styleText()]).toEqual(['fast', 'fast'])
})

it('keeps a pick that a new build interrupts, for the page that loads next', async () => {
  const stale = await import('../staleBuild')
  stale.reloadOnStaleBuild(() => undefined)
  const { setSkin } = await fresh()
  await setSkin('a', [skin('a', async () => { window.dispatchEvent(new Event('vite:preloadError')); throw new Error('gone') })])
  expect(JSON.parse(localStorage.getItem('yaco-skin')!)).toEqual({ id: 'a', css: '' })
})
