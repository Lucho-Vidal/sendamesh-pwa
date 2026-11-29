/**
 * Módulo 6: Mapa Topográfico Offline (Leaflet Local + OpenTopoMap/OSM + Tracks .GPX + Capas SendaMesh).
 */

import { db, STORES } from '../db/indexed-db.js';
import { gpsManager } from '../services/gps-manager.js';
import {
  TILE_PROVIDERS,
  MAX_TILES_PER_BATCH,
  getTilesInBounds,
  estimateDownloadSizeKB,
  downloadZone,
  getTileCacheStats,
  clearTileCache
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
  regional: { label: 'Regional (z11–13)', min: 11, max: 13 },
  travesia: { label: 'Travesía (z11–14)', min: 11, max: 14 },
  cumbre: { label: 'Detalle cumbre (z12–15)', min: 12, max: 15 }
};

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
let layerVisibility = { trails: true, radio: true, gpx: true };
let activeAbortController = null;
let lastViewCenter = null;
let lastViewZoom = 12;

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

export async function renderOfflineMap(container, { notify }) {
  // Limpiar instancia previa de Leaflet si el DOM se vuelve a renderizar
  if (mapInstance) {
    lastViewCenter = mapInstance.getCenter();
    lastViewZoom = mapInstance.getZoom();
    mapInstance.remove();
    mapInstance = null;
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
            Curvas de nivel OpenTopoMap / OSM descargables, tracks <code>.gpx</code> en IndexedDB y tu GPS (${escapeHtml(gps.label)}).
          </p>
        </div>
        <div class="action-row">
          <button id="btn-map-center-gps" class="btn btn-sm btn-primary">📍 Mi GPS</button>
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
          💾 Caché: <strong class="mono">${cacheStats.tileCount}</strong> tiles (~${cacheStats.estimatedMB} MB)
        </span>
      </div>

      <!-- Lienzo Leaflet -->
      <div class="map-frame card">
        <div id="sendamesh-leaflet-map" class="leaflet-canvas" aria-label="Mapa topográfico interactivo"></div>
        <div class="map-statusbar mono small">
          <span id="map-cursor-info">Tocá cualquier punto del mapa para medir distancia y rumbo desde tu GPS</span>
          <span id="map-zoom-info">Zoom: ${lastViewZoom}</span>
        </div>
      </div>

      <div class="two-col-grid">
        <!-- Panel Descargador de Zonas Offline -->
        <div class="card">
          <div class="card-header">
            <h2 class="card-title">⬇️ Descargar Zona para Uso Sin Señal</h2>
            ${
              cacheStats.tileCount > 0
                ? `<button id="btn-clear-tiles" class="btn btn-xs btn-ghost">Vaciar caché</button>`
                : ''
            }
          </div>
          <p class="muted small">
            Encuadrá tu valle o cerro en el mapa de arriba antes de salir de casa. Los mapas OpenTopoMap/OSM son libres y se guardan localmente (máx. ${MAX_TILES_PER_BATCH} tiles por lote).
          </p>

          <div class="form-grid">
            <label class="field">
              <span>Nombre de la zona</span>
              <input id="zone-name-input" type="text" placeholder="Ej. El Chaltén — Fitz Roy" />
            </label>
            <label class="field">
              <span>Nivel de detalle</span>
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

          <div id="zone-estimate-box" class="hint-box mono">Calculando tiles del encuadre actual...</div>

          <div id="zone-progress-wrap" class="progress-wrap" hidden>
            <div class="progress-track"><div id="zone-progress-bar" class="progress-bar" style="width:0%"></div></div>
            <span id="zone-progress-text" class="small mono">0%</span>
          </div>

          <div class="action-row">
            <button id="btn-download-zone" class="btn btn-primary">Descargar esta zona offline</button>
            <button id="btn-cancel-zone" class="btn btn-outline" hidden>Cancelar</button>
          </div>

          ${
            zones.length > 0
              ? `
            <div class="zone-list">
              <span class="small"><strong>Zonas guardadas en el dispositivo (${zones.length})</strong></span>
              ${zones
                .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
                .map(
                  (z) => `
                <div class="node-row">
                  <div>
                    <strong>${escapeHtml(z.name)}</strong>
                    <div class="muted small mono">z${z.minZoom}–${z.maxZoom} · ${z.tileCount} tiles (~${(z.sizeKB / 1024).toFixed(1)} MB)</div>
                  </div>
                  <button class="btn btn-xs btn-ghost" data-goto-zone="${z.id}">Ver</button>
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
            Cargá archivos <code>.gpx</code> desde tu teléfono (Wikiloc, IGN, reloj deportivo). Quedan guardados en IndexedDB y se ven incluso fuera de los tiles descargados.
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

  // Inicializar Leaflet
  const startLat = lastViewCenter ? lastViewCenter.lat : gps.lat;
  const startLon = lastViewCenter ? lastViewCenter.lng : gps.lon;
  const map = window.L.map('sendamesh-leaflet-map', {
    zoomControl: true,
    preferCanvas: true
  }).setView([startLat, startLon], lastViewZoom);
  mapInstance = map;

  const provider = TILE_PROVIDERS[currentProviderId] || TILE_PROVIDERS.opentopomap;
  const baseLayer = window.L.tileLayer(provider.urlTemplate, {
    maxZoom: provider.maxZoom,
    attribution: provider.attribution,
    crossOrigin: true
  }).addTo(map);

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

  // Capa Senderos (trail_reports)
  const trailsLayer = window.L.layerGroup();
  activeReports.forEach((r) => {
    const coords = extractLatLon(r.location);
    if (!coords) return;
    const style = REPORT_ICONS[r.category] || { emoji: '📍', cls: 'marker-neutral' };
    const dist = haversineKm(gps.lat, gps.lon, coords.lat, coords.lon);
    window.L.marker([coords.lat, coords.lon], { icon: makeDivIcon(style.emoji, style.cls) })
      .bindPopup(
        `<strong>${escapeHtml(r.trail_name)}</strong><br/>
         <span>${escapeHtml(r.description)}</span><br/>
         <span class="mono small">📏 ${formatDistance(dist)} ${r.elevation_masl ? `· ⛰️ ${r.elevation_masl} m` : ''}</span>`
      )
      .addTo(trailsLayer);
  });
  if (layerVisibility.trails) trailsLayer.addTo(map);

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

  // Estimador en vivo de tiles del encuadre actual
  const estimateBox = container.querySelector('#zone-estimate-box');
  const zoomInfo = container.querySelector('#map-zoom-info');
  const getMapBoundsObj = () => {
    const b = map.getBounds();
    return {
      north: b.getNorth(),
      south: b.getSouth(),
      east: b.getEast(),
      west: b.getWest()
    };
  };

  const updateEstimate = () => {
    const preset = ZOOM_PRESETS[currentZoomPreset] || ZOOM_PRESETS.travesia;
    const tiles = getTilesInBounds(getMapBoundsObj(), preset.min, preset.max);
    const kb = estimateDownloadSizeKB(tiles.length);
    const mb = (kb / 1024).toFixed(1);
    const overLimit = tiles.length > MAX_TILES_PER_BATCH;
    zoomInfo.textContent = `Zoom: ${map.getZoom()}`;
    estimateBox.innerHTML = overLimit
      ? `⚠️ Encuadre actual: <strong>${tiles.length} tiles</strong> (máx. ${MAX_TILES_PER_BATCH}). Acercá un poco el mapa para descargar.`
      : `Encuadre actual (${preset.label}): <strong>${tiles.length} tiles</strong> (~${mb} MB)`;
  };

  map.on('moveend zoomend', updateEstimate);
  updateEstimate();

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

  // Eventos UI
  container.querySelector('#btn-map-center-gps')?.addEventListener('click', () => {
    const cur = gpsManager.getStatus().position;
    map.setView([cur.lat, cur.lon], Math.max(map.getZoom(), 13));
    gpsMarker.setLatLng([cur.lat, cur.lon]).openPopup();
  });

  container.querySelector('#sel-map-provider')?.addEventListener('change', (e) => {
    currentProviderId = e.target.value;
    const nextProv = TILE_PROVIDERS[currentProviderId];
    baseLayer.setUrl(nextProv.urlTemplate);
    notify(`Capa cambiada a ${nextProv.name}`, 'info');
  });

  container.querySelector('#sel-zoom-preset')?.addEventListener('change', (e) => {
    currentZoomPreset = e.target.value;
    updateEstimate();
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

  // Descargar zona offline
  const btnDl = container.querySelector('#btn-download-zone');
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
        name: nameInput || `Zona ${new Date().toLocaleDateString('es-AR')}`,
        bounds: getMapBoundsObj(),
        minZoom: preset.min,
        maxZoom: preset.max,
        providerId: currentProviderId,
        signal: activeAbortController.signal,
        onProgress: ({ completed, total, percent }) => {
          progBar.style.width = `${percent}%`;
          progText.textContent = `${percent}% (${completed}/${total} tiles)`;
        }
      });
      notify(`¡Zona "${zone.name}" lista offline! (${zone.downloaded} tiles bajados)`, 'success');
      renderOfflineMap(container, { notify });
    } catch (err) {
      notify(err.message, 'error');
      btnDl.disabled = false;
      btnCancel.hidden = true;
    } finally {
      activeAbortController = null;
    }
  });

  btnCancel?.addEventListener('click', () => {
    activeAbortController?.abort();
  });

  container.querySelector('#btn-clear-tiles')?.addEventListener('click', async () => {
    await clearTileCache();
    notify('Caché de tiles topográficos vaciado', 'info');
    renderOfflineMap(container, { notify });
  });

  // Ir a zona guardada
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
