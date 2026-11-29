/**
 * Servicio de Descarga y Caché de Tiles Topográficos Offline (OpenTopoMap / OSM).
 *
 * Usa Cache Storage dedicado ('sendamesh-map-tiles-v1') compartido con sw.js
 * y límites responsables de fair-use (máx. 600 tiles por zona, concurrencia 4).
 */

import { db, STORES } from '../db/indexed-db.js';
import { generateUUID } from '../utils/geo.js';

export const TILE_CACHE_NAME = 'sendamesh-map-tiles-v1';
export const MAX_TILES_PER_BATCH = 600;
const AVG_TILE_KB = 22;
const CONCURRENCY = 4;

export const TILE_PROVIDERS = {
  opentopomap: {
    id: 'opentopomap',
    name: 'OpenTopoMap (Curvas de nivel)',
    urlTemplate: 'https://a.tile.opentopomap.org/{z}/{x}/{y}.png',
    maxZoom: 16,
    attribution: '© OpenStreetMap, SRTM | © OpenTopoMap (CC-BY-SA)'
  },
  osm: {
    id: 'osm',
    name: 'OpenStreetMap Estándar',
    urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    maxZoom: 18,
    attribution: '© OpenStreetMap contributors (ODbL)'
  }
};

/**
 * Convierte latitud/longitud a coordenadas de tile Slippy Map (Web Mercator).
 */
export function latLonToTile(lat, lon, zoom) {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, Number(lat)));
  const n = 2 ** zoom;
  const x = Math.floor(((Number(lon) + 180) / 360) * n);
  const latRad = (clampedLat * Math.PI) / 180;
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  );
  return {
    z: zoom,
    x: Math.max(0, Math.min(n - 1, x)),
    y: Math.max(0, Math.min(n - 1, y))
  };
}

/**
 * Devuelve la lista de tiles { z, x, y } que cubren un rectángulo geográfico.
 */
export function getTilesInBounds(bounds, minZoom, maxZoom) {
  const tiles = [];
  for (let z = minZoom; z <= maxZoom; z++) {
    const nw = latLonToTile(bounds.north, bounds.west, z);
    const se = latLonToTile(bounds.south, bounds.east, z);
    const minX = Math.min(nw.x, se.x);
    const maxX = Math.max(nw.x, se.x);
    const minY = Math.min(nw.y, se.y);
    const maxY = Math.max(nw.y, se.y);

    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        tiles.push({ z, x, y });
      }
    }
  }
  return tiles;
}

export function estimateDownloadSizeKB(tileCount) {
  return Math.round(tileCount * AVG_TILE_KB);
}

export function buildTileUrl(providerId, { z, x, y }) {
  const provider = TILE_PROVIDERS[providerId] || TILE_PROVIDERS.opentopomap;
  return provider.urlTemplate
    .replace('{z}', String(z))
    .replace('{x}', String(x))
    .replace('{y}', String(y));
}

/**
 * Descarga los tiles de una zona y los almacena en Cache Storage para uso 100% offline.
 */
export async function downloadZone({
  name,
  bounds,
  minZoom,
  maxZoom,
  providerId = 'opentopomap',
  onProgress,
  signal
}) {
  if (!('caches' in window)) {
    throw new Error('Tu navegador no soporta Cache Storage para mapas offline.');
  }

  const tiles = getTilesInBounds(bounds, minZoom, maxZoom);
  if (tiles.length === 0) {
    throw new Error('No hay tiles válidos en el área seleccionada.');
  }
  if (tiles.length > MAX_TILES_PER_BATCH) {
    throw new Error(
      `El área seleccionada tiene ${tiles.length} tiles (máximo ${MAX_TILES_PER_BATCH} por lote para uso responsable). Acercá un poco el zoom o elegí menos niveles.`
    );
  }

  const cache = await caches.open(TILE_CACHE_NAME);
  let completed = 0;
  let downloaded = 0;
  let skipped = 0;
  let failed = 0;
  let cursor = 0;

  async function worker() {
    while (cursor < tiles.length) {
      if (signal?.aborted) return;
      const tile = tiles[cursor++];
      const url = buildTileUrl(providerId, tile);
      try {
        const existing = await cache.match(url);
        if (existing) {
          skipped++;
        } else {
          const res = await fetch(url, { mode: 'cors', signal });
          if (res.ok) {
            await cache.put(url, res.clone());
            downloaded++;
          } else {
            failed++;
          }
        }
      } catch (err) {
        if (err.name === 'AbortError') return;
        failed++;
      } finally {
        completed++;
        onProgress?.({
          completed,
          total: tiles.length,
          downloaded,
          skipped,
          failed,
          percent: Math.round((completed / tiles.length) * 100)
        });
      }
    }
  }

  const workers = Array.from({ length: Math.min(CONCURRENCY, tiles.length) }, () => worker());
  await Promise.all(workers);

  if (signal?.aborted) {
    throw new Error('Descarga cancelada por el usuario.');
  }

  const zoneRecord = {
    id: generateUUID(),
    name: name || `Zona z${minZoom}–${maxZoom}`,
    bounds,
    minZoom,
    maxZoom,
    providerId,
    tileCount: tiles.length,
    downloaded,
    failed,
    sizeKB: estimateDownloadSizeKB(tiles.length - failed),
    created_at: new Date().toISOString()
  };

  await db.put(STORES.OFFLINE_ZONES, zoneRecord);
  return zoneRecord;
}

export async function getTileCacheStats() {
  if (!('caches' in window)) return { tileCount: 0, estimatedMB: '0.0' };
  const cache = await caches.open(TILE_CACHE_NAME);
  const keys = await cache.keys();
  const estMB = (keys.length * AVG_TILE_KB) / 1024;
  return {
    tileCount: keys.length,
    estimatedMB: estMB.toFixed(1)
  };
}

export async function clearTileCache() {
  if ('caches' in window) {
    await caches.delete(TILE_CACHE_NAME);
  }
  const zones = await db.getAll(STORES.OFFLINE_ZONES);
  for (const z of zones) {
    await db.delete(STORES.OFFLINE_ZONES, z.id);
  }
}
