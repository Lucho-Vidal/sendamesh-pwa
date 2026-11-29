/**
 * Módulo 6: Mapa Topográfico Offline v1.2.0
 * - Capa Leaflet personalizada conectada a IndexedDB (funciona en móvil HTTP y HTTPS sin error Cache Storage)
 * - Pantalla Completa universal (iOS/Android/PC + Esc)
 * - Descargador por radio en km (5/10/15/25 km) con rectángulo visual y peso en MB en vivo
 * - Exportar / Importar packs de mapa offline (PC -> Celular) + Importador .GPX
 * - Foco automático desde Novedades de Sendero
 */

import { db, STORES } from '../db/indexed-db.js';
import { gpsManager } from '../services/gps-manager.js';
import {
  TILE_PROVIDERS,
  MAX_TILES_PER_BATCH,
  OFFLINE_TILE_DATA_URL,
  boundsFromCenterRadiusKm,
  getTilesInBounds,
  estimateDownloadSizeKB,
  getTileBlob,
  saveTileBlob,
  downloadZone,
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
  haversineKm
} from '../utils/geo.js';

const ZOOM_PRESETS = {
  regional: { label: 'Regional (z10–13)', min: 10, max: 13 },
  travesia: { label: 'Travesía (z11–14)', min: 11, max: 14 },
  cumbre: { label: 'Detalle cumbre (z12–15)', min: 12, max: 15 }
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
let layerVisibility = { trails: true, radio: true, gpx: true };
let activeAbortController = null;
let lastViewCenter = null;
let lastViewZoom = 12;
let pendingMapFocus = null;
let escHandler = null;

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

/**
 * Capa Leaflet personalizada que lee primero de IndexedDB (funciona incluso sin Cache Storage / HTTP local)
 * y guarda automáticamente cada tile descargado online.
 */
function createOfflineTileLayer(provider) {
  const OfflineLayer = window.L.TileLayer.extend({
    createTile(coords, done) {
      const img = document.createElement('img');
      img.alt = '';
      img.setAttribute('role', 'presentation');
      const url = this.getTileUrl(coords);

      getTileBlob(url)
        .then((blob) => {
          if (blob) {
            const objUrl = URL.createObjectURL(blob);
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

          if (!navigator.onLine) {
            img.onload = () => done(null, img);
            img.src = OFFLINE_TILE_DATA_URL;
            return;
          }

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
            .catch(() => {
              img.onload = () => done(null, img);
              img.src = OFFLINE_TILE_DATA_URL;
            });
        })
        .catch(() => {
          img.onload = () => done(null, img);
          img.src = OFFLINE_TILE_DATA_URL;
        });

      return img;
    }
  });

  return new OfflineLayer(provider.urlTemplate, {
    maxZoom: provider.maxZoom,
    attribution: provider.attribution,
    crossOrigin: true
  });
}

export async function renderOfflineMap(container, { notify }) {
  if (escHandler) {
    window.removeEventListener('keydown', escHandler);
    escHandler = null;
  }
  document.body.classList.remove('map-fullscreen-lock');

  if (mapInstance) {
    lastViewCenter = mapInstance.getCenter();
    lastViewZoom = mapInstance.getZoom();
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
        <span class="chip" style="cursor:default">
          💾 Guardados: <strong class="mono">${cacheStats.tileCount}</strong> tiles (${cacheStats.estimatedMB} MB)
        </span>
      </div>

      <!-- Lienzo Leaflet (soporta modo pantalla completa) -->
      <div id="map-frame" class="map-frame card">
        <button id="btn-map-fs-overlay" class="map-fs-trigger" title="Ver mapa en pantalla completa" aria-label="Pantalla completa">
          ⛶ Pantalla completa
        </button>
        <div class="map-floating-controls">
          <button id="btn-fs-gps" class="btn btn-sm btn-primary">📍 Mi GPS</button>
          <button id="btn-fs-exit" class="btn btn-sm btn-accent">✕ Salir pantalla completa</button>
        </div>
        <div id="sendamesh-leaflet-map" class="leaflet-canvas" aria-label="Mapa topográfico interactivo"></div>
        <div class="map-statusbar mono small">
          <span id="map-cursor-info">Tocá cualquier punto del mapa para medir distancia y rumbo desde tu GPS</span>
          <span id="map-zoom-info">Zoom: ${lastViewZoom}</span>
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
            El <strong>recuadro punteado naranja</strong> en el mapa indica el área exacta que se descargará alrededor del centro actual.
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
            <button id="btn-fit-download-box" class="btn btn-ghost btn-sm">Encuadrar área</button>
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

        <!-- Panel Importador de Tracks .GPX Offline -->
        <div class="card">
          <div class="card-header">
            <h2 class="card-title">🧵 Tracks .GPX Offline</h2>
            <label class="btn btn-sm btn-accent" style="cursor:pointer">
              + Importar .GPX
              <input id="gpx-file-input" type="file" accept=".gpx,application/gpx+xml,text/xml" hidden />
            </label>
          </div>
          <p class="muted small">
            Un archivo <code>.gpx</code> dibuja la ruta exacta del sendero sobre el mapa y calcula distancia + desnivel. Podés bajarlos gratis de <strong>Wikiloc</strong> o <strong>Waymarked Trails</strong> y cargarlos aquí.
          </p>

          <div class="node-list">
            ${
              tracks.length === 0
                ? `<div class="empty-state small">Todavía no cargaste ningún track <code>.gpx</code>.</div>`
                : tracks
                    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
                    .map(
                      (t, idx) => `
                  <div class="node-row">
                    <div>
                      <div style="display:flex;align-items:center;gap:6px">
                        <span class="track-swatch" style="background:${TRACK_COLORS[idx % TRACK_COLORS.length]}"></span>
                        <strong>${escapeHtml(t.name)}</strong>
                      </div>
                      <div class="muted small mono">
                        📏 ${t.distanceKm} km · ↗ ${t.ascentM} m+ · ↘ ${t.descentM} m-
                        ${t.maxEle ? ` · ⛰️ máx ${t.maxEle} m` : ''}
                      </div>
                    </div>
                    <div class="action-row" style="gap:4px">
                      <button class="btn btn-xs btn-ghost" data-zoom-track="${t.id}" title="Centrar en track">🔍</button>
                      <button class="btn btn-xs btn-ghost" data-toggle-track="${t.id}" title="Mostrar/Ocultar">${t.visible !== false ? '👁️' : '🙈'}</button>
                      <button class="btn btn-xs btn-ghost" data-delete-track="${t.id}" title="Eliminar">🗑️</button>
                    </div>
                  </div>
                `
                    )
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

  // Inicializar Leaflet con rueda de mouse y botones cómodos en PC
  const startLat = focus ? focus.lat : lastViewCenter ? lastViewCenter.lat : gps.lat;
  const startLon = focus ? focus.lon : lastViewCenter ? lastViewCenter.lng : gps.lon;
  const startZoom = focus?.zoom || lastViewZoom;

  const map = window.L.map('sendamesh-leaflet-map', {
    zoomControl: true,
    scrollWheelZoom: true,
    preferCanvas: true
  }).setView([startLat, startLon], startZoom);
  mapInstance = map;

  let provider = TILE_PROVIDERS[currentProviderId] || TILE_PROVIDERS.opentopomap;
  let baseLayer = createOfflineTileLayer(provider).addTo(map);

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
  gpsMarker.addTo(gpsLayer);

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

  // Capa Radio VHF / Mesh
  const radioLayer = window.L.layerGroup();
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
  if (layerVisibility.radio) radioLayer.addTo(map);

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
    (t.waypoints || []).forEach((w) => {
      window.L.circleMarker([w.lat, w.lon], { radius: 6, color, fillColor: '#fff', fillOpacity: 1, weight: 2 })
        .bindPopup(`<strong>${escapeHtml(w.name)}</strong>${w.ele ? `<br/>⛰️ ${Math.round(w.ele)} m` : ''}`)
        .addTo(gpxLayer);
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

    if (downloadRect) map.removeLayer(downloadRect);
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

  // Botones Mi GPS
  const centerOnGps = () => {
    const cur = gpsManager.getStatus().position;
    map.setView([cur.lat, cur.lon], Math.max(map.getZoom(), 13));
    gpsMarker.setLatLng([cur.lat, cur.lon]).openPopup();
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

  container.querySelector('#btn-fit-download-box')?.addEventListener('click', () => {
    if (downloadRect) map.fitBounds(downloadRect.getBounds(), { padding: [20, 20] });
  });

  container.querySelectorAll('[data-layer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.layer;
      layerVisibility[key] = !layerVisibility[key];
      btn.classList.toggle('active', layerVisibility[key]);
      const targetLayer = key === 'trails' ? trailsLayer : key === 'radio' ? radioLayer : gpxLayer;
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
      await db.delete(STORES.GPX_TRACKS, btn.dataset.deleteTrack);
      notify('Track GPX eliminado', 'info');
      renderOfflineMap(container, { notify });
    });
  });
}
