import { SKINS, type Skin } from '../skins'
import { ignoreStaleBuild, isReloading } from './staleBuild'
import { store } from './storage'
import { paintBrowserBar } from './theme'

// The entry holds the CSS too, so that index.html applies it before the first paint.
const KEY = 'yaco-skin'
interface Saved { id: string; css: string }

let saved: Saved | null = read()
let latest = 0
const listeners = new Set<() => void>()

function read(): Saved | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? 'null') as Saved | null
  } catch {
    return null
  }
}

function apply(next: Saved | null): void {
  saved = next
  let style = document.getElementById(KEY)
  if (next) {
    if (!style) {
      style = document.createElement('style')
      style.id = KEY
      document.head.append(style)
    }
    style.textContent = next.css
    document.documentElement.dataset.skin = next.id
    store(KEY, JSON.stringify(next))
  } else {
    style?.remove()
    delete document.documentElement.dataset.skin
    localStorage.removeItem(KEY)
  }
  paintBrowserBar()
  listeners.forEach(listener => listener())
}

/** The id of the theme in use, null for Solarized. */
export const getSkin = (): string | null => saved?.id ?? null

export function subscribeSkin(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export async function setSkin(id: string | null, skins: Skin[] = SKINS): Promise<void> {
  const request = ++latest
  const skin = skins.find(s => s.id === id)
  const css = skin && (await skin.load().catch(e => {
    if (!isReloading()) throw e
    return { default: '' } // The new page loads the CSS.
  })).default
  if (request !== latest) return
  apply(skin && css !== undefined ? { id: skin.id, css } : null)
}

/** After the start: take the CSS of this build, or Solarized when the theme is gone. */
export function refreshSkin(skins: Skin[] = SKINS): void {
  if (!saved) return
  const { id, css } = saved
  const skin = skins.find(s => s.id === id)
  if (!skin) return apply(null)
  const request = latest
  ignoreStaleBuild(skin.load)
    .then(({ default: current }) => { if (request === latest && current !== css) apply({ id, css: current }) })
    .catch(e => console.warn('[skin] the saved colors stay:', e))
}
