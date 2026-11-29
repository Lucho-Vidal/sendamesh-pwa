/**
 * Módulo 1: Novedades y Puntos Críticos de Sendero (Trail Reports).
 * Soporta creación 100% offline, captura desde el GPS activo (Reloj BLE / Celular / Manual),
 * filtrado por categoría/severidad y envío compacto vía radio Mesh LoRa.
 */

import { db, STORES } from '../db/indexed-db.js';
import { syncEngine } from '../db/sync-engine.js';
import { supabase } from '../services/supabase-client.js';
import { gpsManager } from '../services/gps-manager.js';
import { bleMesh } from '../services/ble-mesh.js';
import { setPendingMapFocus } from './offline-map.js';
import {
  extractLatLon,
  formatCoords,
  formatDistance,
  generateUUID,
  haversineKm,
  toEWKTPoint,
  toGeoJSONPoint
} from '../utils/geo.js';

const CATEGORY_META = {
  WATER_SOURCE: { label: 'Fuente de Agua', badgeClass: 'badge-water', icon: '💧' },
  BLOCKED_TRAIL: { label: 'Sendero Cortado', badgeClass: 'badge-warning', icon: '🪵' },
  HAZARD: { label: 'Peligro / Hielo', badgeClass: 'badge-critical', icon: '⚠️' },
  CAMP_SITE: { label: 'Campamento', badgeClass: 'badge-forest', icon: '⛺' },
  SHELTER: { label: 'Refugio', badgeClass: 'badge-neutral', icon: '🛖' }
};

const WATER_LABELS = {
  ABUNDANT: 'Caudal abundante',
  LOW: 'Caudal bajo',
  DRY: 'Seco',
  FROZEN: 'Congelado'
};

const SEVERITY_LABELS = {
  INFO: 'Informativo',
  WARNING: 'Precaución',
  CRITICAL: 'Crítico'
};

let activeCategory = 'ALL';
let showForm = false;

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function relativeTime(iso) {
  const diffMin = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (diffMin < 60) return `Hace ${diffMin} min`;
  const hrs = Math.round(diffMin / 60);
  if (hrs < 24) return `Hace ${hrs} h`;
  return `Hace ${Math.round(hrs / 24)} d`;
}

function remainingDays(expiresIso) {
  const diffHrs = Math.round((new Date(expiresIso).getTime() - Date.now()) / 3600000);
  if (diffHrs <= 0) return 'Vencido';
  if (diffHrs < 24) return `Vence en ${diffHrs} h`;
  return `Vigente ${Math.ceil(diffHrs / 24)} d`;
}

export async function renderTrailReports(container, { notify }) {
  const allReports = await db.getAll(STORES.TRAIL_REPORTS);
  const now = Date.now();
  const activeReports = allReports
    .filter((r) => r.is_active !== false && new Date(r.expires_at).getTime() > now)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  const gps = gpsManager.getStatus().position;

  const filtered =
    activeCategory === 'ALL'
      ? activeReports
      : activeReports.filter((r) => r.category === activeCategory);

  container.innerHTML = `
    <section class="view-section">
      <div class="view-header">
        <div>
          <h1 class="view-title">Novedades de Sendero</h1>
          <p class="view-subtitle">Estado de vertientes, nieve, peligros y campamentos con vigencia automática.</p>
        </div>
        <button id="btn-toggle-trail-form" class="btn btn-primary">
          ${showForm ? 'Cerrar formulario' : '+ Nuevo Reporte'}
        </button>
      </div>

      <details class="guide-box">
        <summary>ℹ️ ¿Cómo usar Novedades de Sendero?</summary>
        <div class="guide-body">
          <ul>
            <li><strong>Cargar sin señal:</strong> Tocá <em>+ Nuevo Reporte</em> en la montaña. Se guarda en tu teléfono y se sincroniza solo con Supabase al recuperar internet.</li>
            <li><strong>Ubicar en el mapa:</strong> Usá el botón <em>🗺️ Ver en mapa</em> de cualquier tarjeta para ver el punto exacto sobre el mapa topográfico.</li>
            <li><strong>Caducidad automática:</strong> Los reportes vencen según el plazo elegido (ej. 24 h para hielo/nieve) para evitar avisos viejos.</li>
          </ul>
        </div>
      </details>

      ${showForm ? renderFormHtml(gps) : ''}

      <div class="filter-bar" role="tablist" aria-label="Filtrar reportes">
        <button class="chip ${activeCategory === 'ALL' ? 'active' : ''}" data-cat="ALL">Todos (${activeReports.length})</button>
        ${Object.entries(CATEGORY_META)
          .map(
            ([key, meta]) => `
            <button class="chip ${activeCategory === key ? 'active' : ''}" data-cat="${key}">
              ${meta.icon} ${meta.label}
            </button>`
          )
          .join('')}
      </div>

      <div class="card-grid">
        ${
          filtered.length === 0
            ? `<div class="empty-state">
                <p>No hay novedades activas en esta categoría.</p>
                <p class="muted">Podés cargar un reporte sin señal: se guarda en IndexedDB y se sincroniza al volver.</p>
              </div>`
            : filtered.map((r) => renderReportCard(r, gps)).join('')
        }
      </div>
    </section>
  `;

  // Eventos
  container.querySelector('#btn-toggle-trail-form')?.addEventListener('click', () => {
    showForm = !showForm;
    renderTrailReports(container, { notify });
  });

  container.querySelectorAll('.chip[data-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeCategory = btn.dataset.cat;
      renderTrailReports(container, { notify });
    });
  });

  // Botón "Ver en mapa" por reporte
  container.querySelectorAll('[data-map-report]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rep = activeReports.find((r) => r.id === btn.dataset.mapReport);
      if (!rep) return;
      const coords = extractLatLon(rep.location);
      if (!coords) {
        notify('Este reporte no tiene coordenadas válidas', 'warning');
        return;
      }
      setPendingMapFocus({ lat: coords.lat, lon: coords.lon, reportId: rep.id, zoom: 15 });
      window.location.hash = '#map';
    });
  });

  // Botón de broadcast Mesh por reporte
  container.querySelectorAll('[data-mesh-report]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.meshReport;
      const rep = activeReports.find((r) => r.id === id);
      if (!rep) return;
      const entry = await bleMesh.sendPacket({
        type: rep.category === 'WATER_SOURCE' ? 'WTR' : rep.severity === 'CRITICAL' ? 'SOS' : 'TXT',
        callsign: supabase.getUser()?.user_metadata?.callsign || 'SENDA',
        message: `${rep.trail_name}: ${rep.description}`
      });
      notify(
        entry.transmitted
          ? `Transmitido por Mesh LoRa (${entry.bytes} bytes)`
          : `Paquete LoRa listo (${entry.bytes} B) — revisá Radio > Mesh LoRa`,
        'success'
      );
    });
  });

  // Formulario de nuevo reporte
  const form = container.querySelector('#trail-report-form');
  if (form) {
    const catSelect = form.querySelector('#tr-category');
    const waterGroup = form.querySelector('#tr-water-group');
    const toggleWater = () => {
      waterGroup.style.display = catSelect.value === 'WATER_SOURCE' ? 'block' : 'none';
    };
    catSelect.addEventListener('change', toggleWater);
    toggleWater();

    form.querySelector('#btn-refresh-tr-gps')?.addEventListener('click', async () => {
      try {
        const fresh = await gpsManager.getCurrentPosition({ forceRefresh: true });
        form.querySelector('#tr-lat').value = fresh.lat;
        form.querySelector('#tr-lon').value = fresh.lon;
        if (fresh.elevation) form.querySelector('#tr-elev').value = fresh.elevation;
        notify(`Coordenadas actualizadas (${fresh.label})`, 'success');
      } catch (err) {
        notify(err.message, 'error');
      }
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      const lat = Number(fd.get('lat'));
      const lon = Number(fd.get('lon'));
      const elev = fd.get('elevation_masl') ? Number(fd.get('elevation_masl')) : null;
      const expiryDays = Number(fd.get('expiry_days') || 7);
      const id = generateUUID();
      const createdAt = new Date().toISOString();
      const expiresAt = new Date(Date.now() + expiryDays * 24 * 60 * 60 * 1000).toISOString();
      const user = supabase.getUser();

      const localRecord = {
        id,
        trail_name: String(fd.get('trail_name')).trim(),
        category: String(fd.get('category')),
        severity: String(fd.get('severity')),
        description: String(fd.get('description')).trim(),
        location: toGeoJSONPoint(lat, lon),
        elevation_masl: elev,
        water_flow_rate: fd.get('category') === 'WATER_SOURCE' ? String(fd.get('water_flow_rate')) : null,
        is_active: true,
        expires_at: expiresAt,
        created_at: createdAt,
        user_id: user?.id || null,
        _synced: false
      };

      await db.put(STORES.TRAIL_REPORTS, localRecord);

      // Encolar payload compatible con PostGIS
      const remotePayload = {
        id: localRecord.id,
        trail_name: localRecord.trail_name,
        category: localRecord.category,
        severity: localRecord.severity,
        description: localRecord.description,
        location: toEWKTPoint(lat, lon),
        elevation_masl: localRecord.elevation_masl,
        water_flow_rate: localRecord.water_flow_rate,
        is_active: true,
        expires_at: localRecord.expires_at,
        user_id: localRecord.user_id
      };
      await syncEngine.enqueue('trail_reports', 'INSERT', remotePayload);

      showForm = false;
      notify('Reporte guardado offline y encolado para sincronizar', 'success');
      renderTrailReports(container, { notify });
    });
  }
}

function renderFormHtml(gps) {
  return `
    <form id="trail-report-form" class="card form-card">
      <div class="card-header">
        <h2 class="card-title">Cargar novedad en el sendero</h2>
        <button type="button" id="btn-refresh-tr-gps" class="btn btn-sm btn-ghost">
          📍 Usar GPS (${escapeHtml(gps.label)})
        </button>
      </div>

      <div class="form-grid">
        <label class="field">
          <span>Nombre del sendero / sector *</span>
          <input type="text" name="trail_name" required placeholder="Ej. Senda Laguna Torre — Mirador Maestri" />
        </label>

        <label class="field">
          <span>Categoría *</span>
          <select id="tr-category" name="category">
            <option value="WATER_SOURCE">💧 Fuente de Agua</option>
            <option value="HAZARD">⚠️ Peligro / Hielo / Desprendimiento</option>
            <option value="BLOCKED_TRAIL">🪵 Sendero Cortado / Árbol caído</option>
            <option value="CAMP_SITE">⛺ Campamento / Vivac</option>
            <option value="SHELTER">🛖 Refugio</option>
          </select>
        </label>

        <label class="field">
          <span>Severidad</span>
          <select name="severity">
            <option value="INFO">Informativo</option>
            <option value="WARNING">Precaución</option>
            <option value="CRITICAL">Crítico</option>
          </select>
        </label>

        <label id="tr-water-group" class="field">
          <span>Caudal de agua</span>
          <select name="water_flow_rate">
            <option value="ABUNDANT">Abundante</option>
            <option value="LOW">Bajo / Goteo</option>
            <option value="DRY">Seco</option>
            <option value="FROZEN">Congelado</option>
          </select>
        </label>

        <label class="field">
          <span>Latitud *</span>
          <input id="tr-lat" type="number" step="0.000001" name="lat" required value="${gps.lat}" />
        </label>

        <label class="field">
          <span>Longitud *</span>
          <input id="tr-lon" type="number" step="0.000001" name="lon" required value="${gps.lon}" />
        </label>

        <label class="field">
          <span>Altura (msnm)</span>
          <input id="tr-elev" type="number" name="elevation_masl" value="${gps.elevation || ''}" placeholder="Ej. 1150" />
        </label>

        <label class="field">
          <span>Vigencia del aviso</span>
          <select name="expiry_days">
            <option value="1">24 horas (clima / nieve)</option>
            <option value="3">3 días</option>
            <option value="7" selected>7 días</option>
            <option value="30">30 días</option>
          </select>
        </label>
      </div>

      <label class="field">
        <span>Descripción en terreno *</span>
        <textarea name="description" rows="3" required placeholder="Indicá detalles útiles: si hace falta equipo técnico, estado del agua, desvíos..."></textarea>
      </label>

      <div class="form-actions">
        <button type="submit" class="btn btn-primary">Guardar reporte offline</button>
      </div>
    </form>
  `;
}

function renderReportCard(r, gps) {
  const meta = CATEGORY_META[r.category] || CATEGORY_META.HAZARD;
  const coords = extractLatLon(r.location);
  const distKm = coords && gps ? haversineKm(gps.lat, gps.lon, coords.lat, coords.lon) : null;

  return `
    <article class="card report-card severity-${r.severity.toLowerCase()}">
      <div class="card-top-row">
        <span class="badge ${meta.badgeClass}">${meta.icon} ${meta.label}</span>
        <div class="badge-group">
          <span class="badge badge-sev-${r.severity.toLowerCase()}">${SEVERITY_LABELS[r.severity] || r.severity}</span>
          ${r._synced === false ? '<span class="badge badge-pending">Pendiente sync</span>' : ''}
        </div>
      </div>

      <h3 class="card-title">${escapeHtml(r.trail_name)}</h3>
      <p class="card-body">${escapeHtml(r.description)}</p>

      ${
        r.water_flow_rate
          ? `<div class="inline-callout">💧 Estado del agua: <strong>${WATER_LABELS[r.water_flow_rate] || r.water_flow_rate}</strong></div>`
          : ''
      }

      <div class="meta-strip mono">
        ${distKm !== null ? `<span>📏 ${formatDistance(distKm)}</span>` : ''}
        ${r.elevation_masl ? `<span>⛰️ ${r.elevation_masl} msnm</span>` : ''}
        ${coords ? `<span>${formatCoords(coords.lat, coords.lon, 3)}</span>` : ''}
      </div>

      <div class="card-footer">
        <span class="muted small">${relativeTime(r.created_at)} · ${remainingDays(r.expires_at)}</span>
        <div class="action-row" style="gap:6px">
          ${
            coords
              ? `<button class="btn btn-xs btn-outline" data-map-report="${r.id}" title="Ubicar este reporte en el mapa topográfico">🗺️ Ver en mapa</button>`
              : ''
          }
          <button class="btn btn-xs btn-ghost" data-mesh-report="${r.id}" title="Preparar o transmitir por Mesh LoRa">
            📡 Mesh
          </button>
        </div>
      </div>
    </article>
  `;
}
