/**
 * Service worker.
 *
 * Scope is deliberately narrow. This app is useless without its server, so
 * there is no offline story to build — the only goals are installability and
 * not re-downloading the hashed bundle on every launch.
 *
 * Hard rule: never intercept /api or /ws. Caching an auth response or a
 * streamed event would be a correctness bug, not a performance win.
 */
const VERSION = 'aiveos-v2'
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/icon-192.png']

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      // A single missing entry must not fail the whole install.
      .then((cache) => Promise.allSettled(SHELL.map((url) => cache.add(url))))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event

  const url = new URL(request.url)
  // Same-origin only; anything else is not ours to cache.
  if (url.origin !== self.location.origin) return
  if (request.method !== 'GET') return
  if (url.pathname.startsWith('/api') || url.pathname.startsWith('/ws')) return
  if (/^\/r\/[^/]+\/(api|ws)(\/|$)/.test(url.pathname) || url.pathname.startsWith('/runner/')) return

  // Vite emits content-hashed filenames, so these can never go stale.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(request).then(
        (hit) =>
          hit ??
          fetch(request).then((res) => {
            if (res.ok) {
              const copy = res.clone()
              caches.open(VERSION).then((cache) => cache.put(request, copy))
            }
            return res
          }),
      ),
    )
    return
  }

  // Navigations and everything else: network first so a redeploy is picked up
  // immediately, falling back to the cached shell when the server is
  // unreachable (phone on the wrong network, server restarting).
  event.respondWith(
    fetch(request)
      .then((res) => {
        if (res.ok && request.mode === 'navigate') {
          const copy = res.clone()
          caches.open(VERSION).then((cache) => cache.put('/index.html', copy))
        }
        return res
      })
      .catch(() =>
        caches
          .match(request)
          .then((hit) => hit ?? caches.match('/index.html'))
          .then(
            (hit) =>
              hit ??
              new Response('离线，且没有可用的缓存页面。', {
                status: 503,
                headers: { 'Content-Type': 'text/plain; charset=utf-8' },
              }),
          ),
      ),
  )
})

self.addEventListener('push', (event) => {
  let payload = null
  try {
    payload = event.data ? event.data.json() : null
  } catch {
    payload = { title: 'AiveOS 通知', body: event.data ? event.data.text() : '' }
  }
  if (!payload || typeof payload !== 'object') return

  if (payload.kind === 'dismiss' && payload.tag) {
    event.waitUntil(
      self.registration.getNotifications({ tag: payload.tag }).then((list) => {
        for (const item of list) item.close()
      }),
    )
    return
  }

  const title = payload.title || 'AiveOS 通知'
  const options = {
    body: payload.body || '',
    tag: payload.tag || undefined,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: {
      runnerId: payload.runnerId,
      threadId: payload.threadId,
      url: payload.url || '/',
    },
  }
  event.waitUntil(self.registration.showNotification(title, options))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data = event.notification.data || {}
  const targetUrl = typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/'

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) {
          client.postMessage({
            type: 'aiveos:navigate',
            runnerId: data.runnerId,
            threadId: data.threadId,
            url: targetUrl,
          })
          return client.focus()
        }
      }
      return self.clients.openWindow(targetUrl)
    }),
  )
})
