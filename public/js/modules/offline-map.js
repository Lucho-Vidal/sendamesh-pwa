/**
 * Módulo 6: Mapa Topográfico Offline v1.2.0
 * - Capa Leaflet personalizada conectada a IndexedDB (funciona en móvil HTTP y HTTPS sin error Cache Storage)
 * - Pantalla Completa universal (iOS/Android/PC + Esc)
 * - Descargador por radio en km (5/10/15/25 km) con rectángulo visual y peso en MB en vivo
 * - Exportar / Importar packs de mapa offline (PC -> Celular) + Importador .GPX
 * - Foco automático desde Novedades de Sendero
 */

import { db, STORES } from '../db/indexed-db.js';
import { syncEngine } from '../db/sync-engine.js';
import { supabase } from '../services/supabase-client.js';
import { gpsManager } from '../services/gps-manager.js';
import { bleMesh, parseMeshPacket } from '../services/ble-mesh.js';
import { compass, computeTrackNavigation } from '../services/trail-navigator.js';
import {
  TILE_PROVIDERS,
  WAYMARKED_HIKING_URL,
  MAX_TILES_PER_BATCH,
  OFFLINE_TILE_DATA_URL,
  boundsFromCenterRadiusKm,
  getTilesInBounds,
  getTilesAlongTrack,
  estimateDownloadSizeKB,
  findBestCachedTile,
  saveTileBlob,
  downloadZone,
  downloadTrackCorridor,
  getTileCacheStats,
  clearTileCache,
  exportOfflinePack,
  importOfflinePack
} from '../services/offline-tiles.js';
import { parseGPX } from '../utils/gpx-parser.js';
import {
  bearingToCardinal,
  calculateBearing,
  extractLatLon,
  formatCoords,
  formatDistance,
  generateUUID,
  haversineKm,
  toEWKTPoint,
  toGeoJSONPoint
} from '../utils/geo.js';

const ZOOM_PRESETS = {
  regional: { label: 'Regional (z10–13)', min: 10, max: 13 },
  travesia: { label: 'Travesía (z11–14)', min: 11, max: 14 },
  cumbre: { label: 'Detalle cumbre (z12–15)', min: 12, max: 15 },
  ultra: { label: 'Ultra HD (z12–16)', min: 12, max: 16 }
};

const QUICK_DESTINATIONS = [
  { id: 'chalten', label: 'El Chaltén / Fitz Roy', lat: -49.3314, lon: -72.8863, zoom: 12 },
  { id: 'frey', label: 'Bariloche / Ref. Frey', lat: -41.1965, lon: -71.4875, zoom: 12 },
  { id: 'vallecitos', label: 'Vallecitos / Plata', lat: -32.976, lon: -69.349, zoom: 12 },
  { id: 'champaqui', label: 'Cerro Champaquí', lat: -31.988, lon: -64.937, zoom: 12 }
];

const REPORT_ICONS = {
  WATER_SOURCE: { emoji: '💧', cls: 'marker-water' },
  HAZARD: { emoji: '⚠️', cls: 'marker-critical' },
  BLOCKED_TRAIL: { emoji: '🪵', cls: 'marker-warning' },
  CAMP_SITE: { emoji: '⛺', cls: 'marker-forest' },
  SHELTER: { emoji: '🛖', cls: 'marker-neutral' }
};

const TRACK_COLORS = ['#D94E1F', '#1F5E48', '#1D5F8A', '#8E3B9E', '#B36B00'];

let mapInstance = null;
let currentProviderId = 'opentopomap';
let currentZoomPreset = 'travesia';
let currentRadiusKm = 10;
let showDownloadBox = false;
let layerVisibility = { trails: true, radio: true, gpx: true, waymarked: false };
let activeAbortController = null;
let lastViewCenter = null;
let lastViewZoom = null;
let lastViewBearing = 0;
let headingUpMode = false;
let pendingMapFocus = null;
let escHandler = null;
let activeNavTrackId = null;
let compassListener = null;
let lastOffTrailVibe = 0;
let autoLocateAttempted = false;

function waypointSymbolToEmoji(sym = '', name = '') {
  const s = `${sym} ${name}`.toLowerCase();
  if (s.includes('water') || s.includes('agua') || s.includes('arroyo') || s.includes('vertiente')) return '💧';
  if (s.includes('camp') || s.includes('carpa') || s.includes('vivac')) return '⛺';
  if (s.includes('summit') || s.includes('peak') || s.includes('cumbre') || s.includes('cerro')) return '⛰️';
  if (s.includes('shelter') || s.includes('refugio')) return '🛖';
  if (s.includes('photo') || s.includes('scenic') || s.includes('mirador') || s.includes('foto')) return '📷';
  if (s.includes('danger') || s.includes('peligro') || s.includes('hielo')) return '⚠️';
  return '📍';
}

/**
 * Permite a otros módulos (ej. Novedades de Sendero) pedir que el mapa se centre en un punto/reporte.
 */
export function setPendingMapFocus(focus) {
  pendingMapFocus = focus;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function makeDivIcon(emoji, extraClass = '') {
  return window.L.divIcon({
    className: `sm-map-pin ${extraClass}`,
    html: `<span>${emoji}</span>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
    popupAnchor: [0, -16]
  });
}

function renderCroppedBlobToDataUrl(blob, crop) {
  return new Promise((resolve, reject) => {
    const objUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 256;
        canvas.height = 256;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(img, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, 256, 256);
        URL.revokeObjectURL(objUrl);
        resolve(canvas.toDataURL('image/png'));
      } catch (e) {
        URL.revokeObjectURL(objUrl);
        reject(e);
      }
    };
    img.onerror = (e) => {
      URL.revokeObjectURL(objUrl);
      reject(e);
    };
    img.src = objUrl;
  });
}

/**
 * Capa Leaflet personalizada conectada a IndexedDB con overzoom hasta z19:
 * - Si el tile exacto existe en IndexedDB -> lo muestra al instante.
 * - Si está offline (o supera maxNativeZoom) -> busca el tile padre más cercano en IndexedDB
 *   y recorta/escala el cuadrante exacto en canvas, evitando perder el mapa al hacer zoom.
 */
function createOfflineTileLayer(provider) {
  const OfflineLayer = window.L.TileLayer.extend({
    createTile(coords, done) {
      const img = document.createElement('img');
      img.alt = '';
      img.setAttribute('role', 'presentation');
      const url = this.getTileUrl(coords);

      const showFallbackOrParent = async () => {
        const found = await findBestCachedTile(provider.id, coords.z, coords.x, coords.y);
        if (found?.blob) {
          if (found.isParent && found.crop) {
            const dataUrl = await renderCroppedBlobToDataUrl(found.blob, found.crop);
            img.onload = () => done(null, img);
            img.src = dataUrl;
          } else {
            const objUrl = URL.createObjectURL(found.blob);
            img.onload = () => {
              URL.revokeObjectURL(objUrl);
              done(null, img);
            };
            img.src = objUrl;
          }
          return;
        }
        img.onload = () => done(null, img);
        img.src = OFFLINE_TILE_DATA_URL;
      };

      findBestCachedTile(provider.id, coords.z, coords.x, coords.y)
        .then((cached) => {
          // 1. Tile exacto ya guardado en IndexedDB
          if (cached && !cached.isParent) {
            const objUrl = URL.createObjectURL(cached.blob);
            img.onload = () => {
              URL.revokeObjectURL(objUrl);
              done(null, img);
            };
            img.onerror = () => {
              URL.revokeObjectURL(objUrl);
              img.src = OFFLINE_TILE_DATA_URL;
              done(null, img);
            };
            img.src = objUrl;
            return;
          }

          // 2. Si estamos offline o el zoom excede el nativo del proveedor -> usar tile padre escalado
          if (!navigator.onLine || coords.z > (provider.maxNativeZoom || 16)) {
            showFallbackOrParent().catch(() => {
              img.onload = () => done(null, img);
              img.src = OFFLINE_TILE_DATA_URL;
            });
            return;
          }

          // 3. Online: descargar tile nativo y cachearlo en IndexedDB; si falla, usar padre
          fetch(url, { mode: 'cors' })
            .then((res) => (res.ok ? res.blob() : Promise.reject(new Error('HTTP'))))
            .then((netBlob) => {
              saveTileBlob(url, netBlob).catch(() => {});
              const objUrl = URL.createObjectURL(netBlob);
              img.onload = () => {
                URL.revokeObjectURL(objUrl);
                done(null, img);
              };
              img.src = objUrl;
            })
            .catch(() =>
              showFallbackOrParent().catch(() => {
                img.onload = () => done(null, img);
                img.src = OFFLINE_TILE_DATA_URL;
              })
            );
        })
        .catch(() => {
          img.onload = () => done(null, img);
          img.src = OFFLINE_TILE_DATA_URL;
        });

      return img;
    }
  });

  return new OfflineLayer(provider.urlTemplate, {
    maxZoom: 19,
    maxNativeZoom: provider.maxNativeZoom || 16,
    attribution: provider.attribution,
    crossOrigin: true
  });
}

export async function renderOfflineMap(container, { notify }) {
  if (escHandler) {
    window.removeEventListener('keydown', escHandler);
    escHandler = null;
  }
  if (compassListener) {
    window.removeEventListener('sendamesh:compass-updated', compassListener);
    compassListener = null;
  }
  document.body.classList.remove('map-fullscreen-lock');

  if (mapInstance) {
    lastViewCenter = mapInstance.getCenter();
    lastViewZoom = mapInstance.getZoom();
    if (typeof mapInstance.getBearing === 'function') {
      lastViewBearing = mapInstance.getBearing() || 0;
    }
    mapInstance.remove();
    mapInstance = null;
  }

  const focus = pendingMapFocus;
  pendingMapFocus = null;
  if (focus) {
    layerVisibility.trails = true;
  }

  const gps = gpsManager.getStatus().position;
  const [reports, repeaters, tracks, zones, cacheStats] = await Promise.all([
    db.getAll(STORES.TRAIL_REPORTS),
    db.getAll(STORES.RADIO_REPEATERS),
    db.getAll(STORES.GPX_TRACKS),
    db.getAll(STORES.OFFLINE_ZONES),
    getTileCacheStats()
  ]);

  const activeReports = reports.filter(
    (r) => r.is_active !== false && new Date(r.expires_at).getTime() > Date.now()
  );

  container.innerHTML = `
    <section class="view-section">
      <div class="view-header">
        <div>
          <h1 class="view-title">Mapa Topográfico Offline</h1>
          <p class="view-subtitle">
            Curvas de nivel OpenTopoMap / OSM guardadas en IndexedDB, tracks <code>.gpx</code> y tu GPS (${escapeHtml(gps.label)}).
          </p>
        </div>
        <div class="action-row">
          <button id="btn-map-center-gps" class="btn btn-sm btn-primary">📍 Mi GPS</button>
          <button id="btn-map-fullscreen" class="btn btn-sm btn-outline">⛶ Pantalla completa</button>
          <select id="sel-map-provider" class="map-select" aria-label="Capa base del mapa">
            ${Object.values(TILE_PROVIDERS)
              .map(
                (p) =>
                  `<option value="${p.id}" ${p.id === currentProviderId ? 'selected' : ''}>${escapeHtml(p.name)}</option>`
              )
              .join('')}
          </select>
        </div>
      </div>

      <details class="guide-box">
        <summary>ℹ️ ¿Cómo usar el Mapa Offline y los Tracks .GPX?</summary>
        <div class="guide-body">
          <ol>
            <li><strong>Mapa de fondo (tiles topográficos):</strong> Elegí un destino rápido o mové el mapa al centro de tu cerro, seleccioná un <strong>radio en km</strong> (verás el recuadro punteado naranja en el mapa) y mirá el peso en <strong>MB</strong> antes de tocar <em>Descargar esta zona</em>.</li>
            <li><strong>¿Qué es un Track <code>.GPX</code>?</strong> Es un archivo liviano (50 KB–1 MB) que trae <strong>la línea exacta del sendero</strong> y sus waypoints. Podés descargarlo gratis desde <strong>Wikiloc, Waymarked Trails o el IGN</strong> y cargarlo aquí con <em>+ Importar .GPX</em>: funciona incluso si salís del área del mapa descargado.</li>
            <li><strong>Pasar mapas de la PC al celular:</strong> Usá <em>Exportar pack</em> en una zona ya bajada en tu PC y luego <em>Importar pack</em> en tu teléfono.</li>
          </ol>
        </div>
      </details>

      <!-- Destinos rápidos -->
      <div class="filter-bar">
        ${QUICK_DESTINATIONS.map(
          (d) =>
            `<button class="chip" data-quick-dest="${d.id}">🏔️ ${escapeHtml(d.label)}</button>`
        ).join('')}
      </div>

      <!-- Toggles de capas tácticas -->
      <div class="filter-bar">
        <button class="chip ${layerVisibility.trails ? 'active' : ''}" data-layer="trails">
          🥾 Senderos (${activeReports.length})
        </button>
        <button class="chip ${layerVisibility.radio ? 'active' : ''}" data-layer="radio">
          📡 Radio / Mesh (${repeaters.length})
        </button>
        <button class="chip ${layerVisibility.gpx ? 'active' : ''}" data-layer="gpx">
          🧵 Tracks GPX (${tracks.length})
        </button>
        <button class="chip ${layerVisibility.waymarked ? 'active' : ''}" data-layer="waymarked" title="Superponer senderos oficiales de trekking (Waymarked Trails)">
          🧭 Red Senderos
        </button>
        <span class="chip" style="cursor:default">
          💾 Guardados: <strong class="mono">${cacheStats.tileCount}</strong> tiles (${cacheStats.estimatedMB} MB)
        </span>
      </div>

      <!-- Lienzo Leaflet (soporta modo pantalla completa, rotación 360° y HUD Navegación) -->
      <div id="map-frame" class="map-frame card">
        <button id="btn-map-fs-overlay" class="map-fs-trigger" title="Ver mapa en pantalla completa" aria-label="Pantalla completa">
          ⛶ Pantalla completa
        </button>
        <div class="map-floating-controls">
          <button id="btn-fs-gps" class="btn btn-sm btn-primary">📍 Mi GPS</button>
          <button id="btn-fs-exit" class="btn btn-sm btn-accent">✕ Salir pantalla completa</button>
        </div>
        <div class="map-rotate-bar" role="group" aria-label="Rotación 360° del mapa">
          <button id="btn-rot-left" class="rot-btn" title="Girar mapa -15° (o usar dos dedos / Shift+Alt+arrastre)">⟲</button>
          <button id="btn-rot-north" class="rot-btn" title="Volver el Norte arriba (0°)">
            <span id="rot-north-arrow" class="rot-north-arrow" style="transform:rotate(${Math.round(lastViewBearing)}deg)">▲</span>
            <span id="rot-angle-label">${Math.round(((lastViewBearing % 360) + 360) % 360)}°</span>
          </button>
          <button id="btn-rot-right" class="rot-btn" title="Girar mapa +15°">⟳</button>
          <button id="btn-rot-heading-up" class="rot-btn ${headingUpMode ? 'active' : ''}" title="Girar mapa automáticamente con la brújula del teléfono">
            🧭 Auto
          </button>
        </div>
        <div id="waze-nav-hud" class="waze-nav-hud" hidden></div>
        <div id="sendamesh-leaflet-map" class="leaflet-canvas" aria-label="Mapa topográfico interactivo"></div>
        <div class="map-statusbar mono small">
          <span id="map-cursor-info">Tocá cualquier punto para medir · Girá 360° con 2 dedos o Shift+Alt+arrastre</span>
          <span id="map-zoom-info">Zoom: ${lastViewZoom ?? (gps.hasRealFix ? 13 : 5)}</span>
        </div>
      </div>

      <div class="two-col-grid">
        <!-- Panel Descargador de Zonas Offline por Radio -->
        <div class="card">
          <div class="card-header">
            <h2 class="card-title">⬇️ Descargar Zona Sin Señal</h2>
            <div class="action-row" style="gap:6px">
              <label class="btn btn-xs btn-ghost" style="cursor:pointer" title="Cargar pack exportado desde PC u otro celular">
                📥 Importar pack
                <input id="pack-import-input" type="file" accept=".json,application/json" hidden />
              </label>
              ${
                cacheStats.tileCount > 0
                  ? `<button id="btn-clear-tiles" class="btn btn-xs btn-ghost">Vaciar caché</button>`
                  : ''
              }
            </div>
          </div>
          <p class="muted small">
            Elegí radio y nivel de zoom. Las zonas ya descargadas quedan delimitadas en <strong>verde</strong> sobre el mapa.
          </p>

          <div class="form-grid">
            <label class="field">
              <span>Nombre de la zona</span>
              <input id="zone-name-input" type="text" placeholder="Ej. El Chaltén — Fitz Roy" />
            </label>
            <label class="field">
              <span>Radio desde el centro</span>
              <select id="sel-radius-km">
                <option value="5" ${currentRadiusKm === 5 ? 'selected' : ''}>5 km (Salida corta)</option>
                <option value="10" ${currentRadiusKm === 10 ? 'selected' : ''}>10 km (Travesía estándar)</option>
                <option value="15" ${currentRadiusKm === 15 ? 'selected' : ''}>15 km (Valle completo)</option>
                <option value="25" ${currentRadiusKm === 25 ? 'selected' : ''}>25 km (Regional)</option>
              </select>
            </label>
            <label class="field">
              <span>Nivel de detalle (zoom)</span>
              <select id="sel-zoom-preset">
                ${Object.entries(ZOOM_PRESETS)
                  .map(
                    ([k, v]) =>
                      `<option value="${k}" ${k === currentZoomPreset ? 'selected' : ''}>${v.label}</option>`
                  )
                  .join('')}
              </select>
            </label>
          </div>

          <div id="zone-estimate-box" class="result-panel">
            <div>
              <span class="result-label">Peso estimado del mapa</span>
              <strong id="est-mb" class="result-value mono">— MB</strong>
            </div>
            <div>
              <span class="result-label">Cantidad de tiles (máx. ${MAX_TILES_PER_BATCH})</span>
              <strong id="est-tiles" class="result-value mono">—</strong>
            </div>
          </div>

          <div id="zone-limit-warning" class="hint-box" hidden></div>

          <div id="zone-progress-wrap" class="progress-wrap" hidden>
            <div class="progress-track"><div id="zone-progress-bar" class="progress-bar" style="width:0%"></div></div>
            <span id="zone-progress-text" class="small mono">0%</span>
          </div>

          <div class="action-row">
            <button id="btn-download-zone" class="btn btn-primary">⬇️ Descargar esta zona</button>
            <button id="btn-fit-download-box" class="btn btn-ghost btn-sm">
              ${showDownloadBox ? '✕ Ocultar recuadro' : '▢ Ver área de descarga'}
            </button>
            <button id="btn-cancel-zone" class="btn btn-outline" hidden>Cancelar</button>
          </div>

          ${
            zones.length > 0
              ? `
            <div class="zone-list">
              <span class="small"><strong>Zonas descargadas en el dispositivo (${zones.length})</strong></span>
              ${zones
                .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
                .map(
                  (z) => `
                <div class="node-row">
                  <div>
                    <strong>${escapeHtml(z.name)}</strong>
                    <div class="muted small mono">z${z.minZoom}–${z.maxZoom} · ${z.tileCount} tiles (~${(z.sizeKB / 1024).toFixed(1)} MB)</div>
                  </div>
                  <div class="action-row" style="gap:4px">
                    <button class="btn btn-xs btn-ghost" data-goto-zone="${z.id}">Ver</button>
                    <button class="btn btn-xs btn-ghost" data-export-zone="${z.id}" title="Exportar archivo para pasar al celular">📤 Exportar</button>
                  </div>
                </div>
              `
                )
                .join('')}
            </div>
          `
              : ''
          }
        </div>

        <!-- Panel Importador de Tracks .GPX Offline + Navegación Guiada -->
        <div class="card">
          <div class="card-header">
            <h2 class="card-title">🧵 Tracks .GPX Offline y Navegación</h2>
            <label class="btn btn-sm btn-accent" style="cursor:pointer">
              + Importar .GPX
              <input id="gpx-file-input" type="file" accept=".gpx,application/gpx+xml,text/xml" hidden />
            </label>
          </div>
          <p class="muted small">
            Cargá un <code>.gpx</code> (ej. de <strong>Wikiloc</strong> con fotos y waypoints), tocá <strong>▶ Navegar ruta</strong> para seguirlo con brújula y alerta de desvío, o <strong>⬇️ Mapa del track</strong> para bajar el mapa en detalle cumbre solo a lo largo de la senda.
          </p>

          <div class="node-list">
            ${
              tracks.length === 0
                ? `<div class="empty-state small">Todavía no cargaste ningún track <code>.gpx</code>.</div>`
                : tracks
                    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
                    .map((t, idx) => {
                      const isNav = activeNavTrackId === t.id;
                      const photoCount = (t.waypoints || []).reduce(
                        (acc, w) => acc + (Array.isArray(w.images) ? w.images.length : 0),
                        0
                      );
                      return `
                  <div class="node-row" style="flex-direction:column;align-items:stretch;gap:8px">
                    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
                      <div>
                        <div style="display:flex;align-items:center;gap:6px">
                          <span class="track-swatch" style="background:${TRACK_COLORS[idx % TRACK_COLORS.length]}"></span>
                          <strong>${escapeHtml(t.name)}</strong>
                        </div>
                        <div class="muted small mono">
                          📏 ${t.distanceKm} km · ↗ ${t.ascentM} m+ · ↘ ${t.descentM} m-
                          ${t.maxEle ? ` · ⛰️ ${t.maxEle} m` : ''}
                          ${photoCount > 0 ? ` · 📷 ${photoCount}` : ''}
                        </div>
                      </div>
                      <div class="action-row" style="gap:4px">
                        <button class="btn btn-xs btn-ghost" data-zoom-track="${t.id}" title="Centrar en track">🔍</button>
                        <button class="btn btn-xs btn-ghost" data-toggle-track="${t.id}" title="Mostrar/Ocultar">${t.visible !== false ? '👁️' : '🙈'}</button>
                        <button class="btn btn-xs btn-ghost" data-delete-track="${t.id}" title="Eliminar">🗑️</button>
                      </div>
                    </div>
                    <div class="action-row" style="gap:6px">
                      <button class="btn btn-xs ${isNav ? 'btn-danger' : 'btn-primary'}" data-nav-track="${t.id}">
                        ${isNav ? '⏹ Detener navegación' : '▶ Navegar ruta'}
                      </button>
                      <button class="btn btn-xs btn-outline" data-corridor-track="${t.id}" title="Descargar mapa z11-15 solo en un corredor de ±1.5 km alrededor del track">
                        ⬇️ Mapa del track
                      </button>
                    </div>
                  </div>
                `;
                    })
                    .join('')
            }
          </div>
        </div>
      </div>
    </section>
  `;

  if (!window.L) {
    container.querySelector('#sendamesh-leaflet-map').innerHTML =
      '<div class="empty-state">No se pudo cargar Leaflet local. Recargá la aplicación.</div>';
    return;
  }

  // Inicializar Leaflet con zoom hasta 19 (overzoom) y vista inicial real
  const defaultZoom = gps.hasRealFix ? 13 : 5;
  const startLat = focus ? focus.lat : lastViewCenter ? lastViewCenter.lat : gps.lat;
  const startLon = focus ? focus.lon : lastViewCenter ? lastViewCenter.lng : gps.lon;
  const startZoom = focus?.zoom || lastViewZoom || defaultZoom;

  const map = window.L.map('sendamesh-leaflet-map', {
    zoomControl: true,
    scrollWheelZoom: true,
    maxZoom: 19,
    preferCanvas: true,
    rotate: true,
    bearing: lastViewBearing,
    touchRotate: true,
    shiftKeyRotate: true,
    rotateControl: false
  }).setView([startLat, startLon], startZoom);
  mapInstance = map;

  // Sincronización de indicadores de rotación 360° (dos dedos, Shift+Alt o botones)
  const rotArrowEl = container.querySelector('#rot-north-arrow');
  const rotAngleEl = container.querySelector('#rot-angle-label');
  const btnHeadingUp = container.querySelector('#btn-rot-heading-up');

  const syncBearingUi = () => {
    const raw = typeof map.getBearing === 'function' ? map.getBearing() || 0 : 0;
    lastViewBearing = raw;
    const norm = Math.round(((raw % 360) + 360) % 360);
    if (rotArrowEl) rotArrowEl.style.transform = `rotate(${raw}deg)`;
    if (rotAngleEl) rotAngleEl.textContent = `${norm}°`;
  };

  map.on('rotate', syncBearingUi);
  syncBearingUi();

  container.querySelector('#btn-rot-left')?.addEventListener('click', () => {
    headingUpMode = false;
    btnHeadingUp?.classList.remove('active');
    if (typeof map.setBearing === 'function') {
      map.setBearing((map.getBearing() || 0) - 15);
      syncBearingUi();
    }
  });

  container.querySelector('#btn-rot-right')?.addEventListener('click', () => {
    headingUpMode = false;
    btnHeadingUp?.classList.remove('active');
    if (typeof map.setBearing === 'function') {
      map.setBearing((map.getBearing() || 0) + 15);
      syncBearingUi();
    }
  });

  container.querySelector('#btn-rot-north')?.addEventListener('click', () => {
    headingUpMode = false;
    btnHeadingUp?.classList.remove('active');
    if (typeof map.setBearing === 'function') {
      map.setBearing(0);
      syncBearingUi();
    }
  });

  btnHeadingUp?.addEventListener('click', async () => {
    if (headingUpMode) {
      headingUpMode = false;
      btnHeadingUp.classList.remove('active');
      notify('Rotación automática con brújula desactivada', 'info');
      return;
    }
    try {
      await compass.start();
      headingUpMode = true;
      btnHeadingUp.classList.add('active');
      notify('Modo Rumbo Arriba activo — el mapa gira con la brújula del teléfono', 'success');
    } catch (err) {
      notify(err.message, 'warning');
    }
  });

  let provider = TILE_PROVIDERS[currentProviderId] || TILE_PROVIDERS.opentopomap;
  let baseLayer = createOfflineTileLayer(provider).addTo(map);

  // Capa opcional de senderos marcados (Waymarked Trails Hiking)
  const waymarkedLayer = window.L.tileLayer(WAYMARKED_HIKING_URL, {
    maxZoom: 19,
    maxNativeZoom: 17,
    opacity: 0.85,
    attribution: '© Waymarked Trails'
  });
  if (layerVisibility.waymarked) waymarkedLayer.addTo(map);

  // Capa siempre visible delimitando en VERDE las zonas ya descargadas offline
  const savedZonesLayer = window.L.layerGroup().addTo(map);
  zones.forEach((z) => {
    if (!z.bounds) return;
    const zBounds = [
      [z.bounds.south, z.bounds.west],
      [z.bounds.north, z.bounds.east]
    ];
    window.L.rectangle(zBounds, {
      color: '#1F5E48',
      weight: 2,
      fillColor: '#1F5E48',
      fillOpacity: 0.08
    })
      .on('click', () => map.fitBounds(zBounds, { padding: [16, 16] }))
      .addTo(savedZonesLayer);

    const centerLat = (z.bounds.north + z.bounds.south) / 2;
    const centerLon = (z.bounds.east + z.bounds.west) / 2;
    window.L.marker([centerLat, centerLon], {
      icon: window.L.divIcon({
        className: 'saved-zone-badge',
        html: `💾 ${escapeHtml(z.name.slice(0, 22))}`,
        iconSize: null
      })
    })
      .on('click', () => map.fitBounds(zBounds, { padding: [16, 16] }))
      .addTo(savedZonesLayer);
  });

  // Auto-ubicar una vez al abrir si aún no hay fix real y el usuario está en GPS Eco
  if (!gps.hasRealFix && !autoLocateAttempted && !focus) {
    autoLocateAttempted = true;
    gpsManager
      .getCurrentPosition()
      .then((realPos) => {
        if (realPos?.hasRealFix && mapInstance) {
          mapInstance.setView([realPos.lat, realPos.lon], 13);
          gpsMarker.setLatLng([realPos.lat, realPos.lon]);
        }
      })
      .catch(() => {});
  }

  // Capa GPS usuario
  const gpsLayer = window.L.layerGroup().addTo(map);
  const gpsMarker = window.L.marker([gps.lat, gps.lon], {
    icon: makeDivIcon('🧭', 'marker-gps'),
    zIndexOffset: 500
  }).bindPopup(
    `<strong>Tu posición (${escapeHtml(gps.label)})</strong><br/><span class="mono">${formatCoords(gps.lat, gps.lon, 5)}</span>${
      gps.elevation ? `<br/>Altura: ${gps.elevation} msnm` : ''
    }`
  );
  if (gps.hasRealFix) {
    gpsMarker.addTo(gpsLayer);
  }

  // Capa Senderos (trail_reports) con mapa de referencias para abrir popup desde Novedades
  const trailsLayer = window.L.layerGroup();
  const reportMarkersMap = new Map();
  activeReports.forEach((r) => {
    const coords = extractLatLon(r.location);
    if (!coords) return;
    const style = REPORT_ICONS[r.category] || { emoji: '📍', cls: 'marker-neutral' };
    const dist = haversineKm(gps.lat, gps.lon, coords.lat, coords.lon);
    const marker = window.L.marker([coords.lat, coords.lon], { icon: makeDivIcon(style.emoji, style.cls) })
      .bindPopup(
        `<strong>${escapeHtml(r.trail_name)}</strong><br/>
         <span>${escapeHtml(r.description)}</span><br/>
         <span class="mono small">📏 ${formatDistance(dist)} ${r.elevation_masl ? `· ⛰️ ${r.elevation_masl} m` : ''}</span>`
      )
      .addTo(trailsLayer);
    reportMarkersMap.set(r.id, marker);
  });
  if (layerVisibility.trails) trailsLayer.addTo(map);

  // Abrir popup si venimos desde "Ver en mapa" en Novedades
  if (focus?.reportId && reportMarkersMap.has(focus.reportId)) {
    setTimeout(() => reportMarkersMap.get(focus.reportId)?.openPopup(), 180);
  }

  // Capa Radio VHF / Mesh (Repetidoras + Paquetes Mesh SOS/POS/WTR recibidos y enviados)
  const radioLayer = window.L.layerGroup();
  const meshMarkersMap = new Map();
  repeaters.forEach((rep) => {
    const coords = extractLatLon(rep.location);
    if (!coords) return;
    const dist = haversineKm(gps.lat, gps.lon, coords.lat, coords.lon);
    const brng = calculateBearing(gps.lat, gps.lon, coords.lat, coords.lon);
    const isLora = rep.subtone_type === 'LORA';
    window.L.marker([coords.lat, coords.lon], {
      icon: makeDivIcon(isLora ? '📡' : '📻', isLora ? 'marker-mesh' : 'marker-forest')
    })
      .bindPopup(
        `<strong>${escapeHtml(rep.name)}</strong><br/>
         <span class="mono">RX: ${Number(rep.tx_freq).toFixed(4)} · TX: ${Number(rep.rx_freq).toFixed(4)} MHz</span><br/>
         <span class="mono small">${escapeHtml(rep.subtone_type)} ${escapeHtml(rep.subtone_val || '')} · ${formatDistance(dist)} (${brng}° ${bearingToCardinal(brng)})</span>`
      )
      .addTo(radioLayer);
  });

  // Paquetes Mesh LoRa con coordenadas (SOS, POS, WTR, TXT)
  const meshMessages = bleMesh.getStatus().messages || [];
  meshMessages.forEach((m) => {
    const pkt = parseMeshPacket(m.payload);
    if (!pkt || typeof pkt.lat !== 'number' || typeof pkt.lon !== 'number' || Number.isNaN(pkt.lat) || Number.isNaN(pkt.lon)) {
      return;
    }
    const dist = haversineKm(gps.lat, gps.lon, pkt.lat, pkt.lon);
    const brng = calculateBearing(gps.lat, gps.lon, pkt.lat, pkt.lon);
    const isSos = pkt.type === 'SOS';
    const emoji = isSos ? '🆘' : pkt.type === 'POS' ? '📡' : pkt.type === 'WTR' ? '💧' : '💬';
    const cls = isSos ? 'marker-critical' : 'marker-mesh';
    const timeStr = new Date(m.timestamp).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });

    const marker = window.L.marker([pkt.lat, pkt.lon], {
      icon: makeDivIcon(emoji, cls),
      zIndexOffset: isSos ? 900 : 400
    })
      .bindPopup(
        `<strong>${emoji} Mesh ${m.direction} · ${escapeHtml(pkt.type)} (${escapeHtml(pkt.callsign)})</strong><br/>
         <span>${escapeHtml(pkt.message || 'Baliza de posición')}</span><br/>
         <span class="mono small">🕒 ${timeStr} · ${formatDistance(dist)} (${brng}° ${bearingToCardinal(brng)})${
          pkt.elevation ? ` · ⛰️ ${pkt.elevation} m` : ''
        }</span>`
      )
      .addTo(radioLayer);
    meshMarkersMap.set(m.id, marker);
  });

  if (focus?.meshPacketId) layerVisibility.radio = true;
  if (layerVisibility.radio) radioLayer.addTo(map);

  if (focus?.meshPacketId && meshMarkersMap.has(focus.meshPacketId)) {
    setTimeout(() => meshMarkersMap.get(focus.meshPacketId)?.openPopup(), 180);
  }

  // Capa Tracks GPX
  const gpxLayer = window.L.layerGroup();
  const trackBoundsMap = new Map();
  tracks.forEach((t, idx) => {
    if (t.visible === false) return;
    const color = TRACK_COLORS[idx % TRACK_COLORS.length];
    if (Array.isArray(t.points) && t.points.length > 1) {
      const latlngs = t.points.map(([la, lo]) => [la, lo]);
      const poly = window.L.polyline(latlngs, { color, weight: 4, opacity: 0.9 })
        .bindPopup(`<strong>${escapeHtml(t.name)}</strong><br/>📏 ${t.distanceKm} km · ↗ ${t.ascentM} m+ · ↘ ${t.descentM} m-`)
        .addTo(gpxLayer);
      trackBoundsMap.set(t.id, poly.getBounds());
    }
    (t.waypoints || []).forEach((w, wIdx) => {
      const emoji = waypointSymbolToEmoji(w.sym, w.name);
      const hasImages = Array.isArray(w.images) && w.images.length > 0;
      const photosHtml = hasImages
        ? `<div class="wpt-photo-grid">${w.images
            .slice(0, 4)
            .map(
              (url) =>
                `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer"><img src="${escapeHtml(url)}" alt="${escapeHtml(w.name)}" loading="lazy" /></a>`
            )
            .join('')}</div>`
        : '';
      const linksHtml =
        Array.isArray(w.links) && w.links.length > 0
          ? `<div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:6px">${w.links
              .slice(0, 2)
              .map(
                (lnk) =>
                  `<a class="btn btn-xs btn-outline" href="${escapeHtml(lnk)}" target="_blank" rel="noopener noreferrer">Ver en Wikiloc ↗</a>`
              )
              .join('')}</div>`
          : '';
      const noPhotoHint =
        !hasImages && emoji === '📷'
          ? `<div class="muted small" style="margin-top:4px">Este GPX de Wikiloc no incluyó la URL de la foto. Podés pegar el link o subir una imagen abajo.</div>`
          : '';
      const popupHtml = `
        <div class="wpt-popup">
          <strong>${emoji} ${escapeHtml(w.name)}</strong>
          ${w.ele ? `<div class="mono small">⛰️ ${Math.round(w.ele)} msnm</div>` : ''}
          ${w.desc ? `<div class="small" style="margin-top:4px">${escapeHtml(w.desc.slice(0, 180))}</div>` : ''}
          ${photosHtml}
          ${linksHtml}
          ${noPhotoHint}
          <div style="margin-top:6px">
            <button class="btn btn-xs btn-ghost" data-attach-wpt-photo="${t.id}:${wIdx}">📷 Adjuntar foto / URL</button>
          </div>
        </div>
      `;
      const marker = window.L.marker([w.lat, w.lon], {
        icon: makeDivIcon(emoji, 'marker-neutral')
      })
        .bindPopup(popupHtml)
        .addTo(gpxLayer);

      marker.on('popupopen', () => {
        const btn = document.querySelector(`[data-attach-wpt-photo="${t.id}:${wIdx}"]`);
        btn?.addEventListener('click', () => openAttachPhotoModal(t.id, wIdx));
      });
    });
  });
  if (layerVisibility.gpx) gpxLayer.addTo(map);

  // Rectángulo visual del área de descarga por radio en km
  let downloadRect = null;
  const estMbEl = container.querySelector('#est-mb');
  const estTilesEl = container.querySelector('#est-tiles');
  const limitWarnEl = container.querySelector('#zone-limit-warning');
  const btnDl = container.querySelector('#btn-download-zone');
  const zoomInfo = container.querySelector('#map-zoom-info');

  const getDownloadBounds = () => {
    const center = map.getCenter();
    return boundsFromCenterRadiusKm(center.lat, center.lng, currentRadiusKm);
  };

  const updateEstimate = () => {
    const bounds = getDownloadBounds();
    const preset = ZOOM_PRESETS[currentZoomPreset] || ZOOM_PRESETS.travesia;
    const tiles = getTilesInBounds(bounds, preset.min, preset.max);
    const kb = estimateDownloadSizeKB(tiles.length);
    const mb = (kb / 1024).toFixed(1);
    const overLimit = tiles.length > MAX_TILES_PER_BATCH;

    if (downloadRect) {
      map.removeLayer(downloadRect);
      downloadRect = null;
    }
    if (showDownloadBox) {
      downloadRect = window.L.rectangle(
        [
          [bounds.south, bounds.west],
          [bounds.north, bounds.east]
        ],
        {
          color: overLimit ? '#b82925' : '#D94E1F',
          weight: 2,
          dashArray: '6, 6',
          fillOpacity: 0.06,
          interactive: false
        }
      ).addTo(map);
    }

    zoomInfo.textContent = `Zoom: ${map.getZoom()}`;
    estMbEl.textContent = `~${mb} MB`;
    estTilesEl.textContent = `${tiles.length} tiles`;

    if (overLimit) {
      limitWarnEl.hidden = false;
      limitWarnEl.textContent = `⚠️ Supera el límite de ${MAX_TILES_PER_BATCH} tiles. Elegí un radio menor o zoom Regional (z10–13) / Travesía (z11–14).`;
      btnDl.disabled = true;
    } else if (tiles.length > 700) {
      limitWarnEl.hidden = false;
      limitWarnEl.textContent = `ℹ️ Descarga grande (${tiles.length} tiles, ~${mb} MB): se descargará con pausa suave y puede tardar 1–2 minutos.`;
      btnDl.disabled = false;
    } else {
      limitWarnEl.hidden = true;
      btnDl.disabled = false;
    }
  };

  map.on('moveend zoomend', updateEstimate);
  updateEstimate();

  // Pantalla Completa universal (CSS 100dvh para iOS + Fullscreen API nativa en PC/Android)
  const mapFrame = container.querySelector('#map-frame');
  const setFullscreen = (enable) => {
    mapFrame.classList.toggle('is-fullscreen', enable);
    document.body.classList.toggle('map-fullscreen-lock', enable);
    if (enable && mapFrame.requestFullscreen && !document.fullscreenElement) {
      mapFrame.requestFullscreen().catch(() => {});
    } else if (!enable && document.fullscreenElement === mapFrame) {
      document.exitFullscreen?.().catch(() => {});
    }
    setTimeout(() => map.invalidateSize(), 80);
  };

  mapFrame.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && mapFrame.classList.contains('is-fullscreen')) {
      mapFrame.classList.remove('is-fullscreen');
      document.body.classList.remove('map-fullscreen-lock');
      setTimeout(() => map.invalidateSize(), 80);
    }
  });

  container.querySelector('#btn-map-fullscreen')?.addEventListener('click', () => setFullscreen(true));
  container.querySelector('#btn-map-fs-overlay')?.addEventListener('click', () => setFullscreen(true));
  container.querySelector('#btn-fs-exit')?.addEventListener('click', () => setFullscreen(false));
  escHandler = (e) => {
    if (e.key === 'Escape' && mapFrame.classList.contains('is-fullscreen')) {
      setFullscreen(false);
    }
  };
  window.addEventListener('keydown', escHandler);

  // Toque en el mapa -> medir distancia y rumbo desde el GPS
  map.on('click', (e) => {
    const { lat, lng } = e.latlng;
    const dist = haversineKm(gps.lat, gps.lon, lat, lng);
    const brng = calculateBearing(gps.lat, gps.lon, lat, lng);
    const info = `${formatCoords(lat, lng, 4)} · ${formatDistance(dist)} · Rumbo ${brng}° ${bearingToCardinal(brng)}`;
    container.querySelector('#map-cursor-info').textContent = info;
    window.L.popup()
      .setLatLng(e.latlng)
      .setContent(`<strong>Punto consultado</strong><br/><span class="mono small">${info}</span>`)
      .openOn(map);
  });

  // Botones Mi GPS (pide ubicación real si aún no hay fix)
  const centerOnGps = async () => {
    try {
      const cur = await gpsManager.getCurrentPosition({ forceRefresh: !gpsManager.getStatus().position.hasRealFix });
      if (!cur.hasRealFix) {
        notify('Activá el permiso de ubicación o elegí Reloj BLE / Manual desde el botón superior.', 'warning');
        return;
      }
      if (!map.hasLayer(gpsMarker)) gpsMarker.addTo(gpsLayer);
      map.setView([cur.lat, cur.lon], Math.max(map.getZoom(), 14));
      gpsMarker.setLatLng([cur.lat, cur.lon]).openPopup();
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  container.querySelector('#btn-map-center-gps')?.addEventListener('click', centerOnGps);
  container.querySelector('#btn-fs-gps')?.addEventListener('click', centerOnGps);

  // Destinos rápidos
  container.querySelectorAll('[data-quick-dest]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const dest = QUICK_DESTINATIONS.find((d) => d.id === btn.dataset.quickDest);
      if (!dest) return;
      map.setView([dest.lat, dest.lon], dest.zoom);
      const nameInput = container.querySelector('#zone-name-input');
      if (nameInput && !nameInput.value) nameInput.value = dest.label;
    });
  });

  // Cambio de proveedor (recrea OfflineTileLayer)
  container.querySelector('#sel-map-provider')?.addEventListener('change', (e) => {
    currentProviderId = e.target.value;
    provider = TILE_PROVIDERS[currentProviderId];
    map.removeLayer(baseLayer);
    baseLayer = createOfflineTileLayer(provider).addTo(map);
    baseLayer.bringToBack();
    notify(`Capa cambiada a ${provider.name}`, 'info');
  });

  container.querySelector('#sel-radius-km')?.addEventListener('change', (e) => {
    currentRadiusKm = Number(e.target.value) || 10;
    updateEstimate();
  });

  container.querySelector('#sel-zoom-preset')?.addEventListener('change', (e) => {
    currentZoomPreset = e.target.value;
    updateEstimate();
  });

  const btnToggleBox = container.querySelector('#btn-fit-download-box');
  btnToggleBox?.addEventListener('click', () => {
    showDownloadBox = !showDownloadBox;
    btnToggleBox.textContent = showDownloadBox ? '✕ Ocultar recuadro' : '▢ Ver área de descarga';
    updateEstimate();
    if (showDownloadBox && downloadRect) {
      map.fitBounds(downloadRect.getBounds(), { padding: [20, 20] });
    }
  });

  container.querySelectorAll('[data-layer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.layer;
      layerVisibility[key] = !layerVisibility[key];
      btn.classList.toggle('active', layerVisibility[key]);
      const targetLayer =
        key === 'trails'
          ? trailsLayer
          : key === 'radio'
          ? radioLayer
          : key === 'waymarked'
          ? waymarkedLayer
          : gpxLayer;
      if (layerVisibility[key]) targetLayer.addTo(map);
      else map.removeLayer(targetLayer);
    });
  });

  // Descargar zona offline a IndexedDB
  const btnCancel = container.querySelector('#btn-cancel-zone');
  const progWrap = container.querySelector('#zone-progress-wrap');
  const progBar = container.querySelector('#zone-progress-bar');
  const progText = container.querySelector('#zone-progress-text');

  btnDl?.addEventListener('click', async () => {
    if (!navigator.onLine) {
      notify('Necesitás conexión a internet para descargar una nueva zona antes de salir.', 'warning');
      return;
    }
    const preset = ZOOM_PRESETS[currentZoomPreset] || ZOOM_PRESETS.travesia;
    const nameInput = container.querySelector('#zone-name-input')?.value?.trim();
    activeAbortController = new AbortController();

    btnDl.disabled = true;
    btnCancel.hidden = false;
    progWrap.hidden = false;
    progBar.style.width = '0%';
    progText.textContent = 'Iniciando descarga...';

    try {
      const zone = await downloadZone({
        name: nameInput || `Zona ${currentRadiusKm} km (${new Date().toLocaleDateString('es-AR')})`,
        bounds: getDownloadBounds(),
        minZoom: preset.min,
        maxZoom: preset.max,
        providerId: currentProviderId,
        signal: activeAbortController.signal,
        onProgress: ({ completed, total, percent }) => {
          progBar.style.width = `${percent}%`;
          progText.textContent = `${percent}% (${completed}/${total} tiles)`;
        }
      });
      notify(`¡Zona "${zone.name}" lista offline! (${zone.downloaded} tiles nuevos guardados)`, 'success');
      renderOfflineMap(container, { notify });
    } catch (err) {
      notify(err.message, 'error');
      btnDl.disabled = false;
      btnCancel.hidden = true;
    } finally {
      activeAbortController = null;
    }
  });

  btnCancel?.addEventListener('click', () => activeAbortController?.abort());

  container.querySelector('#btn-clear-tiles')?.addEventListener('click', async () => {
    await clearTileCache();
    notify('Caché de mapas offline vaciado', 'info');
    renderOfflineMap(container, { notify });
  });

  // Ir a zona / Exportar pack PC -> Celular
  container.querySelectorAll('[data-goto-zone]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const z = zones.find((item) => item.id === btn.dataset.gotoZone);
      if (!z?.bounds) return;
      map.fitBounds([
        [z.bounds.south, z.bounds.west],
        [z.bounds.north, z.bounds.east]
      ]);
    });
  });

  container.querySelectorAll('[data-export-zone]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const z = zones.find((item) => item.id === btn.dataset.exportZone);
      if (!z) return;
      notify('Empaquetando tiles offline...', 'info');
      try {
        const jsonStr = await exportOfflinePack(z);
        const blob = new Blob([jsonStr], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `sendamesh-${z.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.json`;
        a.click();
        URL.revokeObjectURL(url);
        notify('Pack exportado. Copialo a tu celular e importalo desde Mapa.', 'success');
      } catch (err) {
        notify(`Error al exportar pack: ${err.message}`, 'error');
      }
    });
  });

  // Importar pack de mapa offline
  container.querySelector('#pack-import-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      notify('Importando mapa offline...', 'info');
      const text = await file.text();
      const res = await importOfflinePack(text);
      notify(`¡Importados ${res.importedCount} tiles de "${res.zone.name}"!`, 'success');
      renderOfflineMap(container, { notify });
    } catch (err) {
      notify(err.message, 'error');
    }
  });

  // Importar archivo .GPX
  container.querySelector('#gpx-file-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseGPX(text, file.name.replace(/\.gpx$/i, ''));
      await db.put(STORES.GPX_TRACKS, parsed);
      notify(`Track "${parsed.name}" importado (${parsed.distanceKm} km, ${parsed.ascentM} m+)`, 'success');
      if (parsed.bounds) {
        lastViewCenter = {
          lat: (parsed.bounds.north + parsed.bounds.south) / 2,
          lng: (parsed.bounds.east + parsed.bounds.west) / 2
        };
        lastViewZoom = 13;
      }
      renderOfflineMap(container, { notify });
    } catch (err) {
      notify(err.message, 'error');
    }
  });

  // Controles de tracks GPX
  container.querySelectorAll('[data-zoom-track]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const b = trackBoundsMap.get(btn.dataset.zoomTrack);
      if (b) map.fitBounds(b, { padding: [24, 24] });
    });
  });

  container.querySelectorAll('[data-toggle-track]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const t = await db.get(STORES.GPX_TRACKS, btn.dataset.toggleTrack);
      if (!t) return;
      t.visible = t.visible === false ? true : false;
      await db.put(STORES.GPX_TRACKS, t);
      renderOfflineMap(container, { notify });
    });
  });

  container.querySelectorAll('[data-delete-track]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (activeNavTrackId === btn.dataset.deleteTrack) activeNavTrackId = null;
      await db.delete(STORES.GPX_TRACKS, btn.dataset.deleteTrack);
      notify('Track GPX eliminado', 'info');
      renderOfflineMap(container, { notify });
    });
  });

  // --- Adjuntar foto local o URL de imagen a un waypoint GPX (guardado offline en IndexedDB) ---
  const openAttachPhotoModal = async (trackId, wptIdx) => {
    const track = await db.get(STORES.GPX_TRACKS, trackId);
    const wpt = track?.waypoints?.[wptIdx];
    if (!track || !wpt) return;

    const backdrop = document.getElementById('modal-backdrop');
    const dialog = document.getElementById('modal-dialog');
    if (!backdrop || !dialog) return;

    dialog.innerHTML = `
      <div class="card-header">
        <h2 class="card-title">📷 Foto para "${escapeHtml(wpt.name)}"</h2>
        <button class="btn btn-xs btn-ghost" id="ap-close">✕</button>
      </div>
      <p class="muted small">
        Podés subir una foto desde tu teléfono/PC (se guarda comprimida en IndexedDB para verla 100% sin señal) o pegar el link directo de una imagen de Wikiloc (clic derecho en la foto de Wikiloc → <em>Copiar dirección de imagen</em>).
      </p>
      <form id="attach-photo-form" class="form-card" style="display:flex;flex-direction:column;gap:10px">
        <label class="field">
          <span>Subir foto desde tu dispositivo (offline)</span>
          <input id="ap-file" type="file" accept="image/*" />
        </label>
        <label class="field">
          <span>O pegar URL directa de imagen (ej. https://s1.wklcdn.com/...)</span>
          <input id="ap-url" type="url" placeholder="https://..." />
        </label>
        <div class="action-row">
          <button type="button" id="ap-cancel" class="btn btn-outline">Cancelar</button>
          <button type="submit" class="btn btn-primary">Guardar foto en waypoint</button>
        </div>
      </form>
    `;
    backdrop.hidden = false;

    const closeAp = () => {
      backdrop.hidden = true;
    };
    dialog.querySelector('#ap-close')?.addEventListener('click', closeAp);
    dialog.querySelector('#ap-cancel')?.addEventListener('click', closeAp);

    const fileToCompressedDataUrl = (file) =>
      new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('No se pudo leer la imagen'));
        reader.onload = () => {
          const img = new Image();
          img.onerror = () => resolve(reader.result);
          img.onload = () => {
            const maxDim = 900;
            const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.round(img.width * scale);
            canvas.height = Math.round(img.height * scale);
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            resolve(canvas.toDataURL('image/jpeg', 0.78));
          };
          img.src = reader.result;
        };
        reader.readAsDataURL(file);
      });

    dialog.querySelector('#attach-photo-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const file = dialog.querySelector('#ap-file')?.files?.[0];
      const urlVal = dialog.querySelector('#ap-url')?.value?.trim();
      if (!file && !urlVal) {
        notify('Elegí una foto o pegá una URL de imagen', 'warning');
        return;
      }

      try {
        const finalSrc = file ? await fileToCompressedDataUrl(file) : urlVal;
        if (!Array.isArray(wpt.images)) wpt.images = [];
        wpt.images.push(finalSrc);
        await db.put(STORES.GPX_TRACKS, track);
        closeAp();
        notify('¡Foto guardada en el waypoint!', 'success');
        renderOfflineMap(container, { notify });
      } catch (err) {
        notify(err.message, 'error');
      }
    });
  };

  // --- Modo Navegación estilo Waze (HUD + Brújula + Alerta de Desvío + Reporte Rápido) ---
  const hudEl = container.querySelector('#waze-nav-hud');

  const openQuickReportModal = () => {
    const curPos = gpsManager.getStatus().position;
    const backdrop = document.getElementById('modal-backdrop');
    const dialog = document.getElementById('modal-dialog');
    if (!backdrop || !dialog) return;

    dialog.innerHTML = `
      <div class="card-header">
        <h2 class="card-title">📍 Reporte Rápido en Ruta</h2>
        <button class="btn btn-xs btn-ghost" id="qr-close">✕</button>
      </div>
      <div class="hint-box mono small">
        GPS actual: ${formatCoords(curPos.lat, curPos.lon, 4)} · ${curPos.elevation || '—'} msnm
      </div>
      <form id="quick-trail-form" class="form-card" style="display:flex;flex-direction:column;gap:10px">
        <label class="field">
          <span>¿Qué encontraste en el sendero?</span>
          <select name="category">
            <option value="WATER_SOURCE">💧 Fuente de Agua</option>
            <option value="HAZARD">⚠️ Peligro / Hielo / Nieve</option>
            <option value="BLOCKED_TRAIL">🪵 Sendero Cortado / Árbol caído</option>
            <option value="CAMP_SITE">⛺ Campamento / Vivac</option>
          </select>
        </label>
        <label class="field">
          <span>Nota breve *</span>
          <input type="text" name="description" required maxlength="140" placeholder="Ej. Vertiente con buen caudal junto al cruce" />
        </label>
        <div class="action-row">
          <button type="button" id="qr-cancel" class="btn btn-outline">Cancelar</button>
          <button type="submit" class="btn btn-primary">Guardar reporte offline</button>
        </div>
      </form>
    `;
    backdrop.hidden = false;

    const closeQr = () => {
      backdrop.hidden = true;
    };
    dialog.querySelector('#qr-close')?.addEventListener('click', closeQr);
    dialog.querySelector('#qr-cancel')?.addEventListener('click', closeQr);

    dialog.querySelector('#quick-trail-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const cat = String(fd.get('category'));
      const desc = String(fd.get('description')).trim();
      const activeTrack = tracks.find((t) => t.id === activeNavTrackId);
      const id = generateUUID();
      const user = supabase.getUser();
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

      const localRecord = {
        id,
        trail_name: activeTrack ? activeTrack.name : 'Reporte en ruta',
        category: cat,
        severity: cat === 'HAZARD' ? 'CRITICAL' : cat === 'BLOCKED_TRAIL' ? 'WARNING' : 'INFO',
        description: desc,
        location: toGeoJSONPoint(curPos.lat, curPos.lon),
        elevation_masl: curPos.elevation || null,
        water_flow_rate: cat === 'WATER_SOURCE' ? 'ABUNDANT' : null,
        is_active: true,
        expires_at: expiresAt,
        created_at: new Date().toISOString(),
        user_id: user?.id || null,
        _synced: false
      };

      await db.put(STORES.TRAIL_REPORTS, localRecord);
      await syncEngine.enqueue('trail_reports', 'INSERT', {
        id: localRecord.id,
        trail_name: localRecord.trail_name,
        category: localRecord.category,
        severity: localRecord.severity,
        description: localRecord.description,
        location: toEWKTPoint(curPos.lat, curPos.lon),
        elevation_masl: localRecord.elevation_masl,
        water_flow_rate: localRecord.water_flow_rate,
        is_active: true,
        expires_at: localRecord.expires_at,
        user_id: localRecord.user_id
      });

      closeQr();
      notify('Reporte rápido guardado en el mapa y encolado offline', 'success');
      renderOfflineMap(container, { notify });
    });
  };

  const renderWazeHud = () => {
    if (!hudEl) return;
    const navTrack = tracks.find((t) => t.id === activeNavTrackId);
    if (!navTrack) {
      hudEl.hidden = true;
      return;
    }

    const curPos = gpsManager.getStatus().position;
    const nav = computeTrackNavigation(curPos, navTrack);
    if (!nav) {
      hudEl.hidden = true;
      return;
    }

    const comp = compass.getStatus();
    // Si la brújula está activa, la flecha rota relativo a hacia dónde mirás; si no, apunta al azimut cardinal
    const arrowDeg =
      comp.active && comp.heading !== null
        ? (nav.targetBearing - comp.heading + 360) % 360
        : nav.targetBearing;

    if (nav.isOffTrail && Date.now() - lastOffTrailVibe > 12000) {
      lastOffTrailVibe = Date.now();
      navigator.vibrate?.([200, 100, 200]);
    }

    hudEl.hidden = false;
    hudEl.classList.toggle('is-offtrail', nav.isOffTrail);
    hudEl.innerHTML = `
      ${
        nav.isOffTrail
          ? `<div class="waze-offtrail-banner">⚠️ FUERA DE SENDA (${nav.offTrailMeters} m) — Volvé hacia ${nav.targetCardinal} (${nav.targetBearing}°)</div>`
          : ''
      }
      <div class="waze-hud-top">
        <div class="nav-arrow-dial" style="transform:rotate(${arrowDeg}deg)" title="Rumbo objetivo: ${nav.targetBearing}° ${nav.targetCardinal}">
          ↑
        </div>
        <div class="waze-hud-metrics">
          <div class="waze-hud-title">🧭 ${escapeHtml(navTrack.name)} (${nav.progressPct}%)</div>
          <div class="waze-hud-stats mono">
            <span><strong>${nav.targetCardinal} ${nav.targetBearing}°</strong></span>
            <span>Faltan <strong>${nav.remainingKm} km</strong></span>
            <span>↗ <strong>+${nav.remainingAscentM} m</strong></span>
            ${
              comp.active && comp.heading !== null
                ? `<span>Brújula: ${comp.cardinal} ${comp.heading}°</span>`
                : ''
            }
          </div>
          ${
            nav.nextWaypoint
              ? `<div class="small muted">Próx: <strong>${escapeHtml(nav.nextWaypoint.name)}</strong> (${formatDistance(nav.nextWaypoint.distanceKm)} · ${nav.nextWaypoint.cardinal})</div>`
              : ''
          }
        </div>
      </div>
      <div class="action-row" style="gap:6px">
        <button id="btn-hud-compass" class="btn btn-xs ${comp.active ? 'btn-primary' : 'btn-outline'}">
          ${comp.active ? '🧭 Brújula ON' : '🧭 Activar brújula'}
        </button>
        <button id="btn-hud-quick-report" class="btn btn-xs btn-accent">+ Reportar aquí</button>
        <button id="btn-hud-stop" class="btn btn-xs btn-ghost">⏹ Terminar</button>
      </div>
    `;

    hudEl.querySelector('#btn-hud-compass')?.addEventListener('click', async () => {
      if (compass.getStatus().active) {
        compass.stop();
        notify('Brújula pausada', 'info');
        renderWazeHud();
        return;
      }
      try {
        await compass.start();
        notify('Brújula activada — girá el teléfono para orientarte', 'success');
        renderWazeHud();
      } catch (err) {
        notify(err.message, 'warning');
      }
    });

    hudEl.querySelector('#btn-hud-quick-report')?.addEventListener('click', openQuickReportModal);

    hudEl.querySelector('#btn-hud-stop')?.addEventListener('click', () => {
      activeNavTrackId = null;
      compass.stop();
      notify('Navegación finalizada', 'info');
      renderOfflineMap(container, { notify });
    });
  };

  compassListener = (e) => {
    if (headingUpMode && typeof map.setBearing === 'function' && typeof e?.detail?.heading === 'number') {
      map.setBearing(-e.detail.heading);
      syncBearingUi();
    }
    if (activeNavTrackId) renderWazeHud();
  };
  window.addEventListener('sendamesh:compass-updated', compassListener);
  renderWazeHud();

  // Botón ▶ Navegar (Waze) en cada track GPX
  container.querySelectorAll('[data-nav-track]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.navTrack;
      if (activeNavTrackId === id) {
        activeNavTrackId = null;
        compass.stop();
        notify('Navegación detenida', 'info');
      } else {
        activeNavTrackId = id;
        layerVisibility.gpx = true;
        const b = trackBoundsMap.get(id);
        if (b) map.fitBounds(b, { padding: [30, 30] });
        notify('Modo Navegación activo — seguí la flecha en el HUD del mapa', 'success');
      }
      renderOfflineMap(container, { notify });
    });
  });

  // Botón ⬇️ Mapa del track (corredor ±1.5 km en z11-15)
  container.querySelectorAll('[data-corridor-track]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!navigator.onLine) {
        notify('Necesitás internet para descargar el corredor del track antes de salir.', 'warning');
        return;
      }
      const track = tracks.find((t) => t.id === btn.dataset.corridorTrack);
      if (!track) return;

      const corridorTiles = getTilesAlongTrack(track.points, 1.5, 11, 15);
      const estMB = (estimateDownloadSizeKB(corridorTiles.length) / 1024).toFixed(1);
      notify(`Descargando corredor de "${track.name}": ${corridorTiles.length} tiles (~${estMB} MB)...`, 'info');

      activeAbortController = new AbortController();
      progWrap.hidden = false;
      btnCancel.hidden = false;
      progBar.style.width = '0%';
      progText.textContent = `0% (0/${corridorTiles.length} tiles)`;

      try {
        const zone = await downloadTrackCorridor({
          track,
          bufferKm: 1.5,
          minZoom: 11,
          maxZoom: 15,
          providerId: currentProviderId,
          signal: activeAbortController.signal,
          onProgress: ({ completed, total, percent }) => {
            progBar.style.width = `${percent}%`;
            progText.textContent = `Corredor: ${percent}% (${completed}/${total} tiles)`;
          }
        });
        notify(`¡Corredor "${zone.name}" descargado! (${zone.downloaded} tiles nuevos)`, 'success');
        renderOfflineMap(container, { notify });
      } catch (err) {
        notify(err.message, 'error');
        btnCancel.hidden = true;
      } finally {
        activeAbortController = null;
      }
    });
  });
}
