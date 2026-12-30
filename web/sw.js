// The build embeds a closed list of local shell URLs. Never cache requests to
// models, imported notes, responses or any URL containing a query string.
const prefix = 'snug-static:' + self.registration.scope + ':'
const current = prefix + '__SHELL_VERSION__'
const urls = new Set(__SHELL_ASSETS__.map(path => new URL(path, self.registration.scope).href))
const start = new URL('index.html', self.registration.scope).href

self.addEventListener('install', event => {
  event.waitUntil(caches.open(current).then(cache =>
    cache.addAll([...urls].map(url => new Request(url, { cache: 'reload', credentials: 'omit', redirect: 'error' })))))
})
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(prefix) && name !== current) await caches.delete(name)
    }
    await self.clients.claim()
  })())
})
self.addEventListener('fetch', event => {
  const { request } = event
  if (request.method !== 'GET' || request.headers.has('Authorization') ||
    request.headers.has('x-api-key') || request.headers.has('x-goog-api-key')) return
  const url = request.url === self.registration.scope && request.mode === 'navigate' ? start : request.url
  if (!urls.has(url)) return
  event.respondWith((async () => {
    if (url === start) {
      try {
        const live = await fetch(request)
        if (live.ok) return live
      } catch { /* Offline. Use the last complete shell, not a partial update. */ }
    }
    const cache = await caches.open(current)
    return await cache.match(url) || fetch(request)
  })())
})
