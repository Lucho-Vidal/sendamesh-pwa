/* SendaMesh Service Worker — Offline-First App Shell + Auto-Update */
const APP_VERSION = 'sendamesh-v1.0.0';
const CACHE_NAME = `app-shell-${APP_VERSION}`;

const APP_SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/css/main.css',
  '/css/components.css',
  '/js/config.js',
  '/js/app.js',
  '/js/db/indexed-db.js',
  '/js/db/seed-data.js',
  '/js/db/sync-engine.js',
  '/js/services/supabase-client.js',
  '/js/services/gps-manager.js',
  '/js/services/ble-mesh.js',
  '/js/utils/geo.js',
  '/js/utils/qr-generator.js',
  '/js/modules/trail-reports.js',
  '/js/modules/radio-directory.js',
  '/js/modules/dispatch.js',
  '/js/modules/logistics.js',
  '/js/modules/community.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL_ASSETS))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith('app-shell-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // No interceptar llamadas a Supabase ni APIs externas dinámicas
  if (url.origin !== self.location.origin) {
    return;
  }

  // Navegación HTML: Network-First con fallback a caché offline
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy));
          return response;
        })
        .catch(() => caches.match('/index.html'))
    );
    return;
  }

  // Assets estáticos del App Shell: Stale-While-Revalidate
  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (response && response.status === 200) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);

      return cached || networkFetch;
    })
  );
});
