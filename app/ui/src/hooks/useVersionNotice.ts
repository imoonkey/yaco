import { useEffect } from 'react'
import { toast } from 'sonner'

const TOAST_ID = 'version-notice'

/** Say that the running app and the installed yaco are not of one release. It asks when the
 *  page opens and each time that it is visible again. A closed notice comes back with a reload. */
export function useVersionNotice(): void {
  useEffect(() => {
    let shown: string | null = null
    const check = async () => {
      if (document.visibilityState !== 'visible') return
      const response = await fetch('/api/version').catch(() => null)
      if (!response?.ok) return // The next check asks again.
      const answer = await response.json().catch(() => null) as { notice: string | null } | null
      // A server from before this route answers with the page.
      const notice = answer ? answer.notice : 'The app is older than this page. Restart yaco-app.'
      if (notice === shown) return
      shown = notice
      if (notice) toast.warning(notice, { id: TOAST_ID, duration: Infinity, closeButton: true })
      else toast.dismiss(TOAST_ID)
    }
    void check()
    document.addEventListener('visibilitychange', check)
    return () => document.removeEventListener('visibilitychange', check)
  }, [])
}
