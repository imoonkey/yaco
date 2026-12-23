import { useEffect } from 'react'

/** Open the session of a tapped push notification. The service worker starts the
 *  app at `/?project=…&session=…`, or sends a message to a page that is open. */
export function usePushNavigation(openSession: (project: string, session: string) => void): void {
  useEffect(() => {
    const url = new URL(window.location.href)
    const project = url.searchParams.get('project')
    const session = url.searchParams.get('session')
    if (!project || !session) return
    // Removed first, so a reload stays where the user went after this.
    url.searchParams.delete('project')
    url.searchParams.delete('session')
    window.history.replaceState(window.history.state, '', url)
    openSession(project, session)
  }, [openSession])

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === 'open-session') openSession(event.data.project, event.data.session)
    }
    navigator.serviceWorker.addEventListener('message', onMessage)
    return () => navigator.serviceWorker.removeEventListener('message', onMessage)
  }, [openSession])
}
