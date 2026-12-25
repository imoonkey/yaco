import { useEffect, useRef } from 'react'

/** What the back button or the back swipe of a phone closes, the newest last. Each has one entry in
 * the history of the browser. One that returns false stays open. */
const layers: (() => void | false)[] = []
let entries = (window.history.state?.layers as number | undefined) ?? 0
let scheduled = false
/** `history.go` tells only later, with a `popstate`, that it is done. */
let going = false
let frozen = false

/** After all changes of a render, so that a menu that opens a dialog moves nothing. */
function sync(): void {
  if (scheduled || going) return
  scheduled = true
  setTimeout(() => {
    scheduled = false
    if (going || frozen) return
    while (entries < layers.length) window.history.pushState({ layers: ++entries }, '')
    if (entries > layers.length) {
      going = true
      window.history.go(layers.length - entries)
    }
  })
}

window.addEventListener('popstate', ({ state }: PopStateEvent) => {
  entries = (state?.layers as number | undefined) ?? 0
  if (going) going = false
  else {
    const left = layers.splice(entries)
    while (left.length && left.at(-1)!() !== false) left.pop()
    layers.push(...left)
  }
  sync()
})

/** Only with a touch screen: on a desktop, back leaves the page as in each other page. */
export function useBackLayer(open: boolean, close: () => void | false): void {
  const latest = useRef(close)
  useEffect(() => { latest.current = close })
  useEffect(() => {
    if (!window.matchMedia?.('(pointer: coarse)').matches) return
    sync() // A reload keeps the entries, but not each layer.
    if (!open) return
    const layer = () => latest.current()
    layers.push(layer)
    sync()
    return () => {
      const at = layers.indexOf(layer)
      if (at !== -1) layers.splice(at, 1)
      sync()
    }
  }, [open])
}

/** For the view of a reload: `history.go` would cancel it while its document has not come. */
export function useFrozenHistory(): void {
  useEffect(() => {
    frozen = true
    return () => {
      frozen = false
      sync()
    }
  }, [])
}
