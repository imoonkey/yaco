import { useEffect } from 'react'

type OpenSession = (project: string, session: string) => void

// The service worker can send a tap before the app is mounted, so the listener starts
// with the module and keeps the last target for the app.
let open: OpenSession | null = null
let waiting: Parameters<OpenSession> | null = null

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', ({ data }: MessageEvent) => {
    if (data?.type !== 'open-session') return
    if (open) open(data.project, data.session)
    else waiting = [data.project, data.session]
  })
}

/** The target of a cold start, `/?project=…&session=…`. Removed from the URL, so a
 *  reload stays where the user went after this. */
function takeUrlTarget(): Parameters<OpenSession> | null {
  const url = new URL(window.location.href)
  const project = url.searchParams.get('project')
  const session = url.searchParams.get('session')
  if (!project || !session) return null
  url.searchParams.delete('project')
  url.searchParams.delete('session')
  window.history.replaceState(window.history.state, '', url)
  return [project, session]
}

/** Open the session of a tapped push notification. */
export function usePushNavigation(openSession: OpenSession): void {
  useEffect(() => {
    open = openSession
    const target = takeUrlTarget()
    const latest = waiting ?? target
    waiting = null
    if (latest) openSession(...latest)
    return () => { open = null }
  }, [openSession])
}
