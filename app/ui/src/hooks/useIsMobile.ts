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

/** One query, because a phone that turns changes from one part to the other: two would report a
 * desktop in between. */
const MOBILE = '(max-width: 768px), (max-height: 500px) and (pointer: coarse)'

export function useIsMobile(): boolean {
  return useMediaQuery(MOBILE)
}

/** For a function that is no hook. */
export const isMobileNow = (): boolean => window.matchMedia(MOBILE).matches

export function useIsWideViewport(): boolean {
  return useMediaQuery('(min-width: 768px)')
}

export function useIsTouch(): boolean {
  return useMediaQuery('(pointer: coarse)')
}

export function useIsLandscape(): boolean {
  return useMediaQuery('(orientation: landscape)')
}
