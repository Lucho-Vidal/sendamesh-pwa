/* SendaMesh Service Worker — Offline-First App Shell + Mapa Topográfico + Auto-Update */
const APP_VERSION = 'sendamesh-v1.3.0';
const CACHE_NAME = `app-shell-${APP_VERSION}`;
const TILE_CACHE_NAME = 'sendamesh-map-tiles-v1';

const TILE_HOSTS = [
  'tile.opentopomap.org',
  'a.tile.opentopomap.org',
  'b.tile.opentopomap.org',
  'c.tile.opentopomap.org',
  'tile.openstreetmap.org',
  'a.tile.openstreetmap.org',
  'b.tile.openstreetmap.org',
  'c.tile.openstreetmap.org'
];

const APP_SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/vendor/leaflet/leaflet.css',
  '/vendor/leaflet/leaflet.js',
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
  '/js/services/offline-tiles.js',
  '/js/services/trail-navigator.js',
  '/js/utils/geo.js',
  '/js/utils/qr-generator.js',
  '/js/utils/gpx-parser.js',
  '/js/modules/trail-reports.js',
  '/js/modules/radio-directory.js',
  '/js/modules/dispatch.js',
  '/js/modules/logistics.js',
  '/js/modules/community.js',
  '/js/modules/offline-map.js'
];

// Tile SVG liviano de respaldo cuando el usuario está offline fuera de la zona descargada
const OFFLINE_GRID_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
  <rect width="256" height="256" fill="#EFECE4"/>
  <path d="M0 64H256M0 128H256M0 192H256M64 0V256M128 0V256M192 0V256" stroke="#DDD8CA" stroke-width="1"/>
  <text x="128" y="124" text-anchor="middle" fill="#8C9690" font-family="sans-serif" font-size="11" font-weight="600">Zona sin mapa offline</text>
  <text x="128" y="142" text-anchor="middle" fill="#9FA8A2" font-family="sans-serif" font-size="10">GPS y tracks GPX activos</text>
</svg>`;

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
          // Preservar siempre TILE_CACHE_NAME al actualizar la app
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

  // Tiles topográficos: Cache-First con guardado automático y grilla SVG offline
  if (TILE_HOSTS.includes(url.hostname)) {
    event.respondWith(
      caches.open(TILE_CACHE_NAME).then((cache) =>
        cache.match(request).then((cached) => {
          if (cached) return cached;
          return fetch(request)
            .then((response) => {
              if (response && response.ok) {
                cache.put(request, response.clone());
              }
              return response;
            })
            .catch(
              () =>
                new Response(OFFLINE_GRID_SVG, {
                  status: 200,
                  headers: { 'Content-Type': 'image/svg+xml' }
                })
            );
        })
      )
    );
    return;
  }

  // No interceptar llamadas a Supabase ni otras APIs externas dinámicas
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
