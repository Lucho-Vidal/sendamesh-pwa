/**
 * Servicio Universal de Mapas Topográficos Offline (IndexedDB + espejo Cache Storage).
 *
 * Almacena los tiles como Blob en IndexedDB ("map_tiles"), garantizando funcionamiento
 * 100% compatible en celulares tanto en HTTPS (Firebase) como en pruebas locales HTTP,
 * sin depender exclusivamente de window.caches.
 */

import { db, STORES } from '../db/indexed-db.js';
import { generateUUID, haversineKm } from '../utils/geo.js';

export const TILE_CACHE_NAME = 'sendamesh-map-tiles-v1';
export const MAX_TILES_PER_BATCH = 4000;
const AVG_TILE_KB = 22;
const CONCURRENCY = 3;
const PACING_MS = 60;

export const TILE_PROVIDERS = {
  opentopomap: {
    id: 'opentopomap',
    name: '⛰️ OpenTopoMap (Curvas de nivel)',
    urlTemplate: 'https://a.tile.opentopomap.org/{z}/{x}/{y}.png',
    maxNativeZoom: 16,
    maxZoom: 19,
    attribution: '© OpenStreetMap, SRTM | © OpenTopoMap (CC-BY-SA)'
  },
  esri_imagery: {
    id: 'esri_imagery',
    name: '🛰️ Satelital HD (Esri / Maxar)',
    urlTemplate: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    maxNativeZoom: 18,
    maxZoom: 19,
    attribution: '© Esri, Maxar, Earthstar Geographics'
  },
  esri_topo: {
    id: 'esri_topo',
    name: '🏔️ Topográfico HD (Esri)',
    urlTemplate: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
    maxNativeZoom: 18,
    maxZoom: 19,
    attribution: '© Esri, HERE, Garmin, OpenStreetMap'
  },
  osm: {
    id: 'osm',
    name: '🗺️ OpenStreetMap Estándar',
    urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    maxNativeZoom: 18,
    maxZoom: 19,
    attribution: '© OpenStreetMap contributors (ODbL)'
  }
};

export const WAYMARKED_HIKING_URL = 'https://tile.waymarkedtrails.org/hiking/{z}/{x}/{y}.png';

export const OFFLINE_TILE_DATA_URL =
  'data:image/svg+xml;charset=UTF-8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
      <rect width="256" height="256" fill="#EFECE4"/>
      <path d="M0 64H256M0 128H256M0 192H256M64 0V256M128 0V256M192 0V256" stroke="#DDD8CA" stroke-width="1"/>
      <text x="128" y="122" text-anchor="middle" fill="#8C9690" font-family="sans-serif" font-size="11" font-weight="600">Sin mapa offline aquí</text>
      <text x="128" y="140" text-anchor="middle" fill="#9FA8A2" font-family="sans-serif" font-size="10">GPS y tracks GPX activos</text>
    </svg>`
  );

/**
 * Calcula un rectángulo geográfico { north, south, east, west } a partir de un centro y un radio en km.
 */
export function boundsFromCenterRadiusKm(lat, lon, radiusKm) {
  const safeRadius = Math.max(1, Number(radiusKm) || 10);
  const latDeg = safeRadius / 110.574;
  const cosLat = Math.max(0.1, Math.cos((Number(lat) * Math.PI) / 180));
  const lonDeg = safeRadius / (111.32 * cosLat);
  return {
    north: Math.min(85, Number((Number(lat) + latDeg).toFixed(5))),
    south: Math.max(-85, Number((Number(lat) - latDeg).toFixed(5))),
    east: Math.min(180, Number((Number(lon) + lonDeg).toFixed(5))),
    west: Math.max(-180, Number((Number(lon) - lonDeg).toFixed(5)))
  };
}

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

export async function getTileBlob(url) {
  try {
    const rec = await db.get(STORES.MAP_TILES, url);
    if (rec?.blob) return rec.blob;
  } catch {
    // Continuar
  }
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(TILE_CACHE_NAME);
      const res = await cache.match(url);
      if (res) return await res.blob();
    } catch {
      // Ignorar
    }
  }
  return null;
}

export async function saveTileBlob(url, blob) {
  await db.put(STORES.MAP_TILES, {
    url,
    blob,
    size: blob.size || 0,
    created_at: Date.now()
  });
}

/**
 * Calcula las coordenadas del tile padre y el cuadrante exacto (0..256 px) para recortar y escalar
 * cuando el usuario hace zoom más allá del nivel descargado offline.
 */
export function computeParentTileCrop(z, x, y, parentZ) {
  const dz = z - parentZ;
  if (dz <= 0) {
    return { parentZ: z, parentX: x, parentY: y, sx: 0, sy: 0, sw: 256, sh: 256 };
  }
  const scale = 2 ** dz;
  const parentX = Math.floor(x / scale);
  const parentY = Math.floor(y / scale);
  const subX = x - parentX * scale;
  const subY = y - parentY * scale;
  const sw = 256 / scale;
  const sh = 256 / scale;
  return {
    parentZ,
    parentX,
    parentY,
    sx: subX * sw,
    sy: subY * sh,
    sw,
    sh
  };
}

/**
 * Busca el tile exacto (z, x, y) en IndexedDB; si no está, sube hasta 6 niveles padre
 * para poder escalarlo en canvas sin perder nunca el mapa offline al hacer zoom.
 */
export async function findBestCachedTile(providerId, z, x, y) {
  const exactUrl = buildTileUrl(providerId, { z, x, y });
  const exactBlob = await getTileBlob(exactUrl);
  if (exactBlob) {
    return { blob: exactBlob, isParent: false, crop: null };
  }

  const minParentZ = Math.max(6, z - 6);
  for (let pz = z - 1; pz >= minParentZ; pz--) {
    const crop = computeParentTileCrop(z, x, y, pz);
    const parentUrl = buildTileUrl(providerId, { z: crop.parentZ, x: crop.parentX, y: crop.parentY });
    const parentBlob = await getTileBlob(parentUrl);
    if (parentBlob) {
      return { blob: parentBlob, isParent: true, crop };
    }
  }
  return null;
}

/**
 * Calcula los tiles deduplicados a lo largo de un track GPX con un corredor de ±bufferKm.
 * Mucho más rápido y liviano que descargar un cuadrado gigante.
 */
export function getTilesAlongTrack(points, bufferKm = 1.5, minZoom = 11, maxZoom = 15) {
  if (!Array.isArray(points) || points.length === 0) return [];
  const sampled = [points[0]];
  let accKm = 0;
  for (let i = 1; i < points.length; i++) {
    accKm += haversineKm(points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]);
    if (accKm >= 0.8 || i === points.length - 1) {
      sampled.push(points[i]);
      accKm = 0;
    }
  }

  const seen = new Map();
  for (const pt of sampled) {
    const b = boundsFromCenterRadiusKm(pt[0], pt[1], bufferKm);
    const list = getTilesInBounds(b, minZoom, maxZoom);
    for (const t of list) {
      const key = `${t.z}/${t.x}/${t.y}`;
      if (!seen.has(key)) seen.set(key, t);
    }
  }
  return Array.from(seen.values());
}

async function fetchTileWithRetry(url, signal) {
  let res = await fetch(url, { mode: 'cors', signal });
  if (res.status === 429) {
    await new Promise((r) => setTimeout(r, 2500));
    res = await fetch(url, { mode: 'cors', signal });
  }
  return res;
}

async function downloadTileList({
  tiles,
  name,
  bounds,
  minZoom,
  maxZoom,
  providerId = 'opentopomap',
  onProgress,
  signal
}) {
  if (tiles.length === 0) {
    throw new Error('No hay tiles válidos en el área seleccionada.');
  }
  if (tiles.length > MAX_TILES_PER_BATCH) {
    throw new Error(
      `El área seleccionada tiene ${tiles.length} tiles (máximo ${MAX_TILES_PER_BATCH} por lote). Reducí el radio en km o el nivel de zoom.`
    );
  }

  let cacheApi = null;
  if (typeof caches !== 'undefined') {
    try {
      cacheApi = await caches.open(TILE_CACHE_NAME);
    } catch {
      cacheApi = null;
    }
  }

  let completed = 0;
  let downloaded = 0;
  let skipped = 0;
  let failed = 0;
  let totalBytes = 0;
  let cursor = 0;

  async function worker() {
    while (cursor < tiles.length) {
      if (signal?.aborted) return;
      const tile = tiles[cursor++];
      const url = buildTileUrl(providerId, tile);
      try {
        const existing = await db.get(STORES.MAP_TILES, url);
        if (existing?.blob) {
          skipped++;
          totalBytes += existing.size || existing.blob.size || 0;
        } else {
          const res = await fetchTileWithRetry(url, signal);
          if (res.ok) {
            const blob = await res.blob();
            await saveTileBlob(url, blob);
            if (cacheApi) {
              cacheApi.put(url, new Response(blob, { headers: { 'Content-Type': blob.type || 'image/png' } })).catch(() => {});
            }
            totalBytes += blob.size || 0;
            downloaded++;
            await new Promise((r) => setTimeout(r, PACING_MS));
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
    throw new Error('Descarga pausada/cancelada. Los tiles ya bajados quedaron guardados y se reanudarán al volver a tocar Descargar.');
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
    sizeKB: Math.round(totalBytes / 1024) || estimateDownloadSizeKB(tiles.length - failed),
    created_at: new Date().toISOString()
  };

  await db.put(STORES.OFFLINE_ZONES, zoneRecord);
  return zoneRecord;
}

/**
 * Descarga los tiles de una zona rectangular y los almacena en IndexedDB.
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
  const overviewMin = Math.min(8, minZoom);
  const overviewMax = Math.min(10, minZoom - 1);
  const overviewTiles = overviewMax >= overviewMin ? getTilesInBounds(bounds, overviewMin, overviewMax) : [];
  const mainTiles = getTilesInBounds(bounds, minZoom, maxZoom);
  const tiles = [...overviewTiles, ...mainTiles];
  return downloadTileList({ tiles, name, bounds, minZoom, maxZoom, providerId, onProgress, signal });
}

/**
 * Descarga un corredor topográfico de ±bufferKm a lo largo de un track GPX (máximo detalle en pocos MB).
 */
export async function downloadTrackCorridor({
  track,
  bufferKm = 1.5,
  minZoom = 11,
  maxZoom = 15,
  providerId = 'opentopomap',
  onProgress,
  signal
}) {
  const tiles = getTilesAlongTrack(track.points, bufferKm, minZoom, maxZoom);
  return downloadTileList({
    tiles,
    name: `Corredor: ${track.name}`,
    bounds: track.bounds,
    minZoom,
    maxZoom,
    providerId,
    onProgress,
    signal
  });
}

export async function getTileCacheStats() {
  try {
    const all = await db.getAll(STORES.MAP_TILES);
    const totalBytes = all.reduce((sum, item) => sum + (item.size || item.blob?.size || 0), 0);
    return {
      tileCount: all.length,
      estimatedMB: (totalBytes / (1024 * 1024)).toFixed(1)
    };
  } catch {
    return { tileCount: 0, estimatedMB: '0.0' };
  }
}

export async function clearTileCache() {
  await db.clear(STORES.MAP_TILES);
  await db.clear(STORES.OFFLINE_ZONES);
  if (typeof caches !== 'undefined') {
    try {
      await caches.delete(TILE_CACHE_NAME);
    } catch {
      // Ignorar
    }
  }
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function dataUrlToBlob(dataUrl) {
  const res = await fetch(dataUrl);
  return res.blob();
}

/**
 * Exporta una zona descargada junto con sus tiles a un archivo .sendamesh-map.json portable (PC -> Celular).
 */
export async function exportOfflinePack(zone) {
  const tiles = getTilesInBounds(zone.bounds, zone.minZoom, zone.maxZoom);
  const packedTiles = [];
  for (const t of tiles) {
    const url = buildTileUrl(zone.providerId || 'opentopomap', t);
    const blob = await getTileBlob(url);
    if (blob) {
      packedTiles.push({ url, dataUrl: await blobToDataUrl(blob) });
    }
  }
  return JSON.stringify({
    format: 'sendamesh-map-pack-v1',
    exported_at: new Date().toISOString(),
    zone,
    tiles: packedTiles
  });
}

/**
 * Importa un archivo .sendamesh-map.json generado en PC u otro dispositivo hacia IndexedDB local.
 */
export async function importOfflinePack(jsonText) {
  const parsed = JSON.parse(jsonText);
  if (parsed?.format !== 'sendamesh-map-pack-v1' || !Array.isArray(parsed.tiles) || !parsed.zone) {
    throw new Error('Archivo inválido. Seleccioná un pack exportado desde SendaMesh (.json).');
  }

  let importedCount = 0;
  for (const item of parsed.tiles) {
    if (item.url && item.dataUrl) {
      const blob = await dataUrlToBlob(item.dataUrl);
      await saveTileBlob(item.url, blob);
      importedCount++;
    }
  }

  const zoneRecord = {
    ...parsed.zone,
    id: generateUUID(),
    name: `${parsed.zone.name} (Importado)`,
    tileCount: importedCount,
    created_at: new Date().toISOString()
  };
  await db.put(STORES.OFFLINE_ZONES, zoneRecord);
  return { zone: zoneRecord, importedCount };
}
