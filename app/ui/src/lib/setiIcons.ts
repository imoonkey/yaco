// Seti icon theme — VS Code file icons (MIT)
// Data from https://github.com/elviswolcott/seti-icons

import definitions from './seti-definitions.json'
import commonIcons from './seti-icons.json'
import moreIconsUrl from './seti-icons-more.json?url'

type IconDef = [string, string]

const files = definitions.files as unknown as Record<string, IconDef>
const extensions = definitions.extensions as unknown as Record<string, IconDef>
const partials = definitions.partials as [string, IconDef][]
const defaultIcon = definitions.default as IconDef

/** The common icons are in the bundle; `loadMoreIcons` adds the others. */
let icons: Record<string, string> = commonIcons
let loading: Promise<void> | null = null

function getDetails(fileName: string): IconDef {
  if (fileName in files) return files[fileName]
  let ext = fileName.slice(fileName.indexOf('.'))
  while (ext !== '') {
    if (ext in extensions) return extensions[ext]
    ext = ext.slice(1)
    ext = ext.slice(ext.indexOf('.'))
  }
  for (const [partial, def] of partials) {
    if (fileName.includes(partial)) return def
  }
  return defaultIcon
}

/** `complete` is false when `svg` is the default icon until `loadMoreIcons` ends. */
export function getIcon(fileName: string): { svg: string; color: string; complete: boolean } {
  const [icon, color] = getDetails(fileName)
  return { svg: icons[icon] ?? icons.default, color, complete: icon in icons }
}

/** Load the icons that are not in the bundle, one time; the next call after a failure tries again.
 *  A plain file and not a module: a module that does not load makes the page load itself again (`staleBuild.ts`). */
export function loadMoreIcons(): Promise<void> {
  loading ??= fetch(moreIconsUrl)
    .then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      icons = { ...icons, ...await res.json() as Record<string, string> }
    })
    .catch((err: unknown) => {
      loading = null
      console.warn('[icons] load failed:', err)
    })
  return loading
}
