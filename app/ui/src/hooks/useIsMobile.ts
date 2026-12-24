import { useEffect, useState } from 'react'

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => {
    if (typeof window === 'undefined') return false
    return window.matchMedia(query).matches
  })

  useEffect(() => {
    const media = window.matchMedia(query)
    const update = () => setMatches(media.matches)

    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [query])

  return matches
}

/** A narrow window, or a phone in landscape. One query, because a phone that turns changes
 *  from one to the other: two queries would report a desktop in between. */
export function useIsMobile(): boolean {
  return useMediaQuery('(max-width: 768px), (max-height: 500px) and (pointer: coarse)')
}

// Width-only check (ignores pointer/orientation): true when the viewport is wide
// enough for layouts that need real horizontal room, e.g. the two-pane Gantt.
// A landscape phone is wide enough; a portrait phone is not.
export function useIsWideViewport(): boolean {
  return useMediaQuery('(min-width: 768px)')
}

export function useIsTouch(): boolean {
  return useMediaQuery('(pointer: coarse)')
}

export function useIsLandscape(): boolean {
  return useMediaQuery('(orientation: landscape)')
}
