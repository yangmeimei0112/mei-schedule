const CACHE_NAME = 'mei-schedule-cache-v1.6.4';
const APP_SHELL_URLS = [
  '/',
  '/index.html',
  '/boot.js',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/pwa-maskable.svg',
  '/pwa-192.png',
  '/pwa-512.png',
  '/pwa-maskable-512.png',
  '/sdk/mei-dock.js'
];
const BUILD_PRECACHE_ASSETS = /*__MEI_BUILD_ASSETS__*/ [];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll([...APP_SHELL_URLS, ...BUILD_PRECACHE_ASSETS]))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Bypass external cloud API calls (Supabase Auth/Rest/Realtime) and external audio streams
  if (url.origin !== self.location.origin) return;

  // Defensively bypass API routes, byte-range requests, and audio/video media streams
  if (
    url.pathname.startsWith('/api/') ||
    req.headers.has('range') ||
    req.destination === 'audio' ||
    req.destination === 'video'
  ) {
    return;
  }

  // Navigation requests: Network-first with fast offline fallback
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', clone));
          return res;
        })
        .catch(() => caches.match('/index.html', { ignoreVary: true }))
    );
    return;
  }

  // Immutable hashed Vite chunks (/assets/*): Cache-First for instant revisit & cold offline loads
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches
        .match(req, { ignoreVary: true })
        .then((cached) => cached || caches.match(url.pathname, { ignoreVary: true }))
        .then((cached) => {
          if (cached) return cached;
          return fetch(req).then((res) => {
            if (res && res.status === 200) {
              const clone = res.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(url.pathname, clone));
            }
            return res;
          });
        })
    );
    return;
  }

  // Other same-origin resources: Stale-While-Revalidate
  event.respondWith(
    caches
      .match(req, { ignoreVary: true })
      .then((cached) => cached || caches.match(url.pathname, { ignoreVary: true }))
      .then((cached) => {
        const networkFetch = fetch(req)
          .then((res) => {
            if (res && res.status === 200) {
              const clone = res.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(url.pathname, clone));
            }
            return res;
          })
          .catch(() => cached);
        return cached || networkFetch;
      })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const rawData =
    event.notification && typeof event.notification.data === 'object' && event.notification.data
      ? event.notification.data
      : {};

  const eventId = typeof rawData.eventId === 'string' && rawData.eventId.trim() ? rawData.eventId.trim() : undefined;
  const taskId = typeof rawData.taskId === 'string' && rawData.taskId.trim() ? rawData.taskId.trim() : undefined;
  const occurrenceDate =
    typeof rawData.occurrenceDate === 'string' && rawData.occurrenceDate.trim()
      ? rawData.occurrenceDate.trim()
      : undefined;
  const kind = typeof rawData.kind === 'string' && rawData.kind.trim() ? rawData.kind.trim() : undefined;

  const params = new URLSearchParams();
  if (eventId) params.set('focusEvent', eventId);
  if (taskId) params.set('focusTask', taskId);
  if (occurrenceDate) params.set('focusDate', occurrenceDate);
  if (kind) params.set('focusKind', kind);
  const queryString = params.toString();
  const targetUrl = queryString ? `/?${queryString}` : '/';

  const clickPayload = {
    type: 'MEI_NOTIFICATION_CLICK',
    eventId,
    taskId,
    occurrenceDate,
    kind
  };

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((windowClients) => {
        const mainClient = windowClients.find((client) => {
          try {
            const parsed = new URL(client.url);
            return parsed.origin === self.location.origin && !parsed.hash.startsWith('#/tray');
          } catch {
            return false;
          }
        });

        if (mainClient) {
          try {
            mainClient.postMessage(clickPayload);
          } catch {
            // Ignore postMessage failures
          }
          if (typeof mainClient.focus === 'function') {
            return mainClient.focus();
          }
          return mainClient;
        }

        if (typeof self.clients.openWindow === 'function') {
          return self.clients.openWindow(targetUrl);
        }
        return undefined;
      })
  );
});
