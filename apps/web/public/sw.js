// Pi needs a live server. Keep the fallback self-contained and never store
// authenticated pages, session data or API streams in Cache Storage.
const offlinePage = `<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Connection lost · Pi Simple Web</title>
  <style>
    :root { color-scheme: light dark; font: 1rem system-ui; }
    body { margin: 0; min-height: 100dvh; display: grid; place-items: center; text-align: center; }
    main { padding: 1.5rem; }
    h1 { font-size: 1.5rem; }
    a { display: inline-block; padding: .8rem 1.2rem; background: CanvasText; color: Canvas; border-radius: .6rem; text-decoration: none; }
  </style>
  <main>
    <h1>Can't reach Pi</h1>
    <p>Check your connection to open your sessions.</p>
    <a href="">Try again</a>
  </main>
  <script>window.addEventListener('online', () => location.reload())</script>
</html>`

// Upgrade existing Home Screen installs without requiring every tab to close.
globalThis.addEventListener('install', event => event.waitUntil(globalThis.skipWaiting()))
globalThis.addEventListener('activate', event => event.waitUntil(globalThis.clients.claim()))

globalThis.addEventListener('push', (event) => {
  const { session, failed } = event.data?.json() || {}
  const path = typeof session === 'string' ? `/sessions/${encodeURIComponent(session)}` : '/'
  const french = globalThis.navigator.language.startsWith('fr')
  const title = french
    ? (failed ? 'Pi · Échec de la réponse' : 'Pi · Réponse terminée')
    : (failed ? 'Pi · Response failed' : 'Pi · Response ready')
  event.waitUntil(globalThis.registration.showNotification(title, {
    body: french ? 'Touchez pour ouvrir la conversation.' : 'Tap to open the conversation.',
    icon: '/pi-192.png',
    tag: path,
    data: { path },
  }))
})

globalThis.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = new URL(event.notification.data?.path || '/', globalThis.location.origin)
  if (url.origin !== globalThis.location.origin)
    return
  event.waitUntil((async () => {
    const windows = await globalThis.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const existing = windows.find(client => new URL(client.url).pathname === url.pathname)
    if (existing)
      return existing.focus()
    return globalThis.clients.openWindow(url.href)
  })())
})

globalThis.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET' || request.mode !== 'navigate')
    return

  const { origin, pathname } = new URL(request.url)
  if (origin !== globalThis.location.origin || !/^\/(?:new\/?|sessions\/[^/]+\/?)?$/.test(pathname))
    return

  event.respondWith(fetch(request).catch(() => new Response(offlinePage, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  })))
})
