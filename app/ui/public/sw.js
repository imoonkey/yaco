// Service worker for push notifications only. It has no `fetch` handler and no
// cache: the app always comes from the server.

self.addEventListener('install', () => self.skipWaiting())

// Every push shows a notification. iOS cancels a subscription that gets pushes
// without one, so the server decides which device needs the push.
self.addEventListener('push', (event) => {
  const { title, body, tag, project, session } = event.data.json()
  event.waitUntil(
    self.registration.showNotification(title, { body, tag, icon: '/icon-192.png', data: { project, session } }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(openSession(event.notification.data))
})

async function openSession({ project, session }) {
  const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  const app = pages.find((page) => new URL(page.url).pathname === '/')
  if (app) {
    app.postMessage({ type: 'open-session', project, session })
    try {
      await app.focus()
      return
    } catch { /* it closed in the meantime */ }
  }
  await self.clients.openWindow(`/?${new URLSearchParams({ project, session })}`)
}
