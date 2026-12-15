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

// Only URLs emitted by this build are eligible. Per-file revisions let the next
// worker reuse unchanged chunks and keep changed icons separate during install.
const assets = new Map(Object.entries(globalThis.__piAssets || {}))
let cachePromise

async function openAssets() {
  cachePromise ??= globalThis.caches.open('pi-simple-web-assets-v1')
  return cachePromise
}

function cacheKey(path) {
  return `${globalThis.location.origin}${path}?revision=${assets.get(path)}`
}

async function loadAsset(cache, path, event) {
  const key = cacheKey(path)
  const hit = await cache.match(key)
  if (hit)
    return hit

  // Reuse the browser's first-load HTTP cache for Nuxt's fingerprinted files.
  // Integrity and redirect checks exclude Access login pages and SPA fallbacks.
  const response = await fetch(path, {
    integrity: assets.get(path),
    redirect: 'error',
    priority: event ? 'auto' : 'low',
    cache: path.startsWith('/_nuxt/') ? 'force-cache' : 'no-cache',
  })
  if (response.status === 200 && !response.redirected
    && !response.headers.get('content-type')?.includes('text/html')
    && !response.headers.get('cache-control')?.includes('no-store')) {
    if (event)
      event.waitUntil(cache.put(key, response.clone()).catch(() => {}))
    else
      await cache.put(key, response)
  }
  return response
}

async function precache() {
  const cache = await openAssets()
  const paths = assets.keys()
  // Bound simultaneous downloads on mobile. A failed asset is retried on use.
  async function next() {
    for (const path of paths)
      await loadAsset(cache, path).catch(() => {})
  }
  await Promise.all(Array.from({ length: 4 }, next))
}

async function prune() {
  const cache = await openAssets()
  const active = new Set([...assets.keys()].map(cacheKey))
  const stale = (await cache.keys()).filter(request => !active.has(request.url))
  await Promise.all(stale.map(request => cache.delete(request)))
}

globalThis.addEventListener('install', (event) => {
  event.waitUntil(precache().catch(() => {}).then(() => globalThis.skipWaiting()))
})

globalThis.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all([
    prune().catch(() => {}),
    globalThis.registration.navigationPreload?.enable().catch(() => {}),
    globalThis.clients.claim(),
  ]))
})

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
  if (request.method !== 'GET')
    return
  const { origin, pathname, search } = new URL(request.url)
  if (origin !== globalThis.location.origin)
    return

  if (request.mode !== 'navigate') {
    if (!search && assets.has(pathname) && !request.headers.has('range') && request.cache !== 'no-store') {
      event.respondWith(openAssets()
        .then(cache => loadAsset(cache, pathname, event))
        .catch(() => fetch(request)))
    }
    return
  }

  // Check Cloudflare Access on every navigation. Start the HTML request while
  // the worker wakes up instead of adding a round trip before loading assets.
  if (!/^\/(?:new\/?|sessions\/[^/]+\/?)?$/.test(pathname))
    return
  event.respondWith(Promise.resolve(event.preloadResponse)
    .then(response => response || fetch(request))
    .catch(() => new Response(offlinePage, {
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    })))
})
