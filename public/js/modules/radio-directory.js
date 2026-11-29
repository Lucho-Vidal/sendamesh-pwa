/**
 * Módulo 2: Directorio de Repetidoras VHF/UHF y Consola de Radiofrecuencia Mesh (LoRa / Meshtastic).
 */

import { db, STORES } from '../db/indexed-db.js';
import { syncEngine } from '../db/sync-engine.js';
import { supabase } from '../services/supabase-client.js';
import { gpsManager } from '../services/gps-manager.js';
import { bleMesh } from '../services/ble-mesh.js';
import {
  bearingToCardinal,
  calculateBearing,
  extractLatLon,
  formatDistance,
  generateUUID,
  haversineKm,
  toEWKTPoint,
  toGeoJSONPoint
} from '../utils/geo.js';

let activeSubTab = 'vhf'; // 'vhf' | 'mesh'
let searchQuery = '';
let showRepeaterForm = false;

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatFreq(val) {
  const num = Number(val);
  if (Number.isNaN(num)) return '—';
  return `${num.toFixed(4)} MHz`;
}

function formatOffset(tx, rx) {
  const diff = Number(rx) - Number(tx);
  if (Math.abs(diff) < 0.0001) return 'Simplex (0.000)';
  const sign = diff > 0 ? '+' : '';
  return `${sign}${diff.toFixed(3)} MHz`;
}

export async function renderRadioDirectory(container, { notify }) {
  const gps = gpsManager.getStatus().position;
  const repeaters = await db.getAll(STORES.RADIO_REPEATERS);
  const meshStatus = bleMesh.getStatus();

  const enriched = repeaters
    .map((r) => {
      const coords = extractLatLon(r.location);
      const distKm = coords && gps ? haversineKm(gps.lat, gps.lon, coords.lat, coords.lon) : null;
      const bearing = coords && gps ? calculateBearing(gps.lat, gps.lon, coords.lat, coords.lon) : null;
      return { ...r, coords, distKm, bearing };
    })
    .filter((r) => {
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return (
        r.name.toLowerCase().includes(q) ||
        r.zone.toLowerCase().includes(q) ||
        (r.organization || '').toLowerCase().includes(q) ||
        String(r.tx_freq).includes(q)
      );
    })
    .sort((a, b) => {
      if (a.distKm === null) return 1;
      if (b.distKm === null) return -1;
      return a.distKm - b.distKm;
    });

  container.innerHTML = `
    <section class="view-section">
      <div class="view-header">
        <div>
          <h1 class="view-title">Radio VHF &amp; Red Mesh</h1>
          <p class="view-subtitle">Repetidoras de emergencia ordenadas por proximidad + enlace LoRa / Meshtastic BLE.</p>
        </div>
        <div class="subtab-switch" role="tablist">
          <button class="subtab-btn ${activeSubTab === 'vhf' ? 'active' : ''}" data-subtab="vhf">📻 Repetidoras VHF</button>
          <button class="subtab-btn ${activeSubTab === 'mesh' ? 'active' : ''}" data-subtab="mesh">
            📡 Mesh LoRa ${meshStatus.connected ? '●' : ''}
          </button>
        </div>
      </div>

      ${activeSubTab === 'vhf' ? renderVhfView(enriched, gps) : renderMeshView(meshStatus, gps)}
    </section>
  `;

  // Cambio de sub-tab
  container.querySelectorAll('[data-subtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeSubTab = btn.dataset.subtab;
      renderRadioDirectory(container, { notify });
    });
  });

  if (activeSubTab === 'vhf') {
    bindVhfEvents(container, enriched, { notify });
  } else {
    bindMeshEvents(container, { notify });
  }
}

function renderVhfView(repeaters, gps) {
  return `
    <div class="toolbar-row">
      <input
        type="search"
        id="radio-search"
        class="search-input"
        placeholder="Buscar por zona, cerro, frecuencia (ej. 146.940) u organismo..."
        value="${escapeHtml(searchQuery)}"
      />
      <button id="btn-toggle-rep-form" class="btn btn-primary">
        ${showRepeaterForm ? 'Cerrar' : '+ Aportar Repetidora'}
      </button>
    </div>

    ${showRepeaterForm ? renderRepeaterForm(gps) : ''}

    <div class="card-grid">
      ${
        repeaters.length === 0
          ? `<div class="empty-state">No se encontraron repetidoras para "${escapeHtml(searchQuery)}".</div>`
          : repeaters
              .map(
                (r) => `
          <article class="card repeater-card">
            <div class="card-top-row">
              <span class="badge ${
                r.subtone_type === 'LORA' ? 'badge-mesh' : 'badge-forest'
              }">${escapeHtml(r.zone)}</span>
              <span class="status-pill status-${(r.operational_status || 'ACTIVE').toLowerCase()}">
                ${r.operational_status === 'ACTIVE' ? 'Activa' : r.operational_status === 'MAINTENANCE' ? 'Mantenimiento' : 'Inactiva'}
              </span>
            </div>

            <h3 class="card-title">${escapeHtml(r.name)}</h3>
            <p class="muted small">${escapeHtml(r.organization || 'Frecuencia comunitaria')}</p>

            <div class="freq-panel mono">
              <div>
                <span class="freq-label">RX Montañista (TX Rep)</span>
                <strong class="freq-value">${formatFreq(r.tx_freq)}</strong>
              </div>
              <div>
                <span class="freq-label">TX Montañista (RX Rep)</span>
                <strong class="freq-value">${formatFreq(r.rx_freq)}</strong>
              </div>
              <div>
                <span class="freq-label">Offset</span>
                <span>${formatOffset(r.tx_freq, r.rx_freq)}</span>
              </div>
              <div>
                <span class="freq-label">Subtono / Perfil</span>
                <span>${r.subtone_type === 'NONE' ? 'Sin subtono' : `${escapeHtml(r.subtone_type)} ${escapeHtml(r.subtone_val || '')}`}</span>
              </div>
            </div>

            <div class="card-footer">
              <div class="meta-strip mono">
                ${
                  r.distKm !== null
                    ? `<span>🧭 ${formatDistance(r.distKm)} · ${r.bearing}° ${bearingToCardinal(r.bearing)}</span>`
                    : ''
                }
                ${r.elevation_masl ? `<span>⛰️ ${r.elevation_masl} m</span>` : ''}
              </div>
              <button class="btn btn-xs btn-ghost" data-copy-rep="${r.id}">Copiar freq</button>
            </div>
          </article>
        `
              )
              .join('')
      }
    </div>
  `;
}

function renderRepeaterForm(gps) {
  return `
    <form id="repeater-form" class="card form-card">
      <h2 class="card-title">Aportar repetidora o nodo Mesh</h2>
      <div class="form-grid">
        <label class="field">
          <span>Nombre *</span>
          <input type="text" name="name" required placeholder="Ej. Repetidora Cerro López" />
        </label>
        <label class="field">
          <span>Zona *</span>
          <input type="text" name="zone" required placeholder="Ej. Bariloche - Nahuel Huapi" />
        </label>
        <label class="field">
          <span>TX Repetidora (MHz) *</span>
          <input type="number" step="0.0001" name="tx_freq" required placeholder="146.9400" />
        </label>
        <label class="field">
          <span>RX Repetidora (MHz) *</span>
          <input type="number" step="0.0001" name="rx_freq" required placeholder="146.3400" />
        </label>
        <label class="field">
          <span>Tipo de Subtono / Modulación</span>
          <select name="subtone_type">
            <option value="NONE">Sin subtono</option>
            <option value="CTCSS" selected>CTCSS (Hz)</option>
            <option value="DCS">DCS (Código)</option>
            <option value="LORA">LoRa Mesh (Preset)</option>
          </select>
        </label>
        <label class="field">
          <span>Valor subtono / preset</span>
          <input type="text" name="subtone_val" placeholder="123.0 / 023 / LongFast" />
        </label>
        <label class="field">
          <span>Organización</span>
          <input type="text" name="organization" placeholder="Club Andino, Defensa Civil, Red Mesh" />
        </label>
        <label class="field">
          <span>Altura (msnm)</span>
          <input type="number" name="elevation_masl" value="${gps.elevation || ''}" />
        </label>
        <label class="field">
          <span>Latitud</span>
          <input type="number" step="0.000001" name="lat" value="${gps.lat}" />
        </label>
        <label class="field">
          <span>Longitud</span>
          <input type="number" step="0.000001" name="lon" value="${gps.lon}" />
        </label>
      </div>
      <div class="form-actions">
        <button type="submit" class="btn btn-primary">Guardar repetidora offline</button>
      </div>
    </form>
  `;
}

function renderMeshView(mesh, gps) {
  return `
    <div class="mesh-layout">
      <div class="card">
        <div class="card-top-row">
          <div>
            <h2 class="card-title">Enlace Radiofrecuencia Mesh (LoRa / Meshtastic)</h2>
            <p class="muted small">
              Región: <strong class="mono">${mesh.region}</strong> · Preset: <strong class="mono">${mesh.preset}</strong> · Canal: <strong class="mono">${mesh.channel}</strong>
            </p>
          </div>
          <span class="status-pill ${mesh.connected ? 'status-active' : 'status-maintenance'}">
            ${mesh.connected ? `Conectado: ${escapeHtml(mesh.nodeName)}` : 'Sin nodo BLE vinculado'}
          </span>
        </div>

        <p class="card-body">
          Conectá tu radio <strong>Meshtastic / LoRa BLE</strong> (Heltec, T-Beam, T-Echo, RAK) para enviar balizas de posición, avisos de agua y alertas SOS sin señal celular. Si el nodo tiene GPS propio, SendaMesh puede usarlo para ahorrar batería del teléfono.
        </p>

        <div class="action-row">
          ${
            mesh.connected
              ? `<button id="btn-mesh-disconnect" class="btn btn-outline">Desconectar nodo BLE</button>`
              : `<button id="btn-mesh-connect" class="btn btn-primary">📡 Vincular Nodo Meshtastic BLE</button>`
          }
          <button id="btn-mesh-beacon" class="btn btn-accent">📍 Enviar Baliza POS</button>
          <button id="btn-mesh-sos" class="btn btn-danger">🆘 Transmitir SOS Mesh</button>
        </div>
        ${
          !mesh.supported
            ? `<p class="hint-box">Tu navegador actual no expone Web Bluetooth. Podés usar Chrome en Android/Desktop para vincular el hardware, o armar/copiar paquetes compactos LoRa (&lt; 200 bytes) aquí abajo.</p>`
            : ''
        }
      </div>

      <form id="mesh-send-form" class="card form-card">
        <h3 class="card-title">Enviar paquete compacto por red Mesh</h3>
        <div class="form-grid">
          <label class="field">
            <span>Tipo de paquete</span>
            <select name="type">
              <option value="TXT">TXT — Mensaje libre</option>
              <option value="WTR">WTR — Reporte de agua / sendero</option>
              <option value="POS">POS — Baliza de posición</option>
              <option value="SOS">SOS — Emergencia</option>
            </select>
          </label>
          <label class="field">
            <span>Tu Callsign / Indicativo</span>
            <input type="text" name="callsign" maxlength="12" value="${escapeHtml(
              supabase.getUser()?.user_metadata?.callsign || 'LU-SENDA'
            )}" />
          </label>
        </div>
        <label class="field">
          <span>Mensaje (optimizado &lt; 200 bytes con coordenadas ${gps.lat.toFixed(4)}, ${gps.lon.toFixed(4)})</span>
          <input type="text" name="message" maxlength="140" required placeholder="Ej. Llegamos bien a Campamento Poincenot, viento moderado" />
        </label>
        <div class="form-actions">
          <button type="submit" class="btn btn-primary">Transmitir / Encolar paquete LoRa</button>
        </div>
      </form>

      <div class="two-col-grid">
        <div class="card">
          <h3 class="card-title">Nodos Mesh detectados (${mesh.nodes.length})</h3>
          <div class="node-list">
            ${mesh.nodes
              .map(
                (n) => `
              <div class="node-row">
                <div>
                  <strong class="mono">${escapeHtml(n.name)}</strong>
                  <div class="muted small mono">${n.id} · ${n.role} · ${n.hops} saltos</div>
                </div>
                <div class="node-metrics mono">
                  <span>SNR ${n.snr} dB</span>
                  <span>🔋 ${n.battery}%</span>
                </div>
              </div>
            `
              )
              .join('')}
          </div>
        </div>

        <div class="card">
          <h3 class="card-title">Tráfico de paquetes Mesh</h3>
          <div class="packet-log">
            ${mesh.messages
              .slice(0, 10)
              .map(
                (m) => `
              <div class="packet-row packet-${m.direction.toLowerCase()}">
                <div class="packet-head">
                  <span class="badge ${m.type === 'SOS' ? 'badge-critical' : 'badge-mesh'}">${m.direction} · ${m.type}</span>
                  <span class="muted small">${new Date(m.timestamp).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}</span>
                </div>
                <code class="packet-payload">${escapeHtml(m.payload)}</code>
              </div>
            `
              )
              .join('')}
          </div>
        </div>
      </div>
    </div>
  `;
}

function bindVhfEvents(container, repeaters, { notify }) {
  const searchEl = container.querySelector('#radio-search');
  searchEl?.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderRadioDirectory(container, { notify });
    const nextInput = container.querySelector('#radio-search');
    if (nextInput) {
      nextInput.focus();
      nextInput.setSelectionRange(searchQuery.length, searchQuery.length);
    }
  });

  container.querySelector('#btn-toggle-rep-form')?.addEventListener('click', () => {
    showRepeaterForm = !showRepeaterForm;
    renderRadioDirectory(container, { notify });
  });

  container.querySelectorAll('[data-copy-rep]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const rep = repeaters.find((r) => r.id === btn.dataset.copyRep);
      if (!rep) return;
      const text = `${rep.name} (${rep.zone}) | RX: ${rep.tx_freq} MHz | TX: ${rep.rx_freq} MHz | ${rep.subtone_type} ${rep.subtone_val || ''}`;
      await navigator.clipboard?.writeText(text).catch(() => {});
      notify('Frecuencia copiada al portapapeles', 'success');
    });
  });

  const form = container.querySelector('#repeater-form');
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const lat = Number(fd.get('lat'));
    const lon = Number(fd.get('lon'));
    const tx = Number(fd.get('tx_freq'));
    const rx = Number(fd.get('rx_freq'));
    const id = generateUUID();

    const localRep = {
      id,
      name: String(fd.get('name')).trim(),
      zone: String(fd.get('zone')).trim(),
      tx_freq: tx,
      rx_freq: rx,
      offset_mhz: Number((rx - tx).toFixed(4)),
      subtone_type: String(fd.get('subtone_type')),
      subtone_val: String(fd.get('subtone_val') || '').trim() || null,
      location: toGeoJSONPoint(lat, lon),
      elevation_masl: fd.get('elevation_masl') ? Number(fd.get('elevation_masl')) : null,
      organization: String(fd.get('organization') || '').trim() || null,
      operational_status: 'ACTIVE',
      verified_at: new Date().toISOString(),
      created_by: supabase.getUser()?.id || null,
      _synced: false
    };

    await db.put(STORES.RADIO_REPEATERS, localRep);
    await syncEngine.enqueue('radio_repeaters', 'INSERT', {
      id: localRep.id,
      name: localRep.name,
      zone: localRep.zone,
      tx_freq: localRep.tx_freq,
      rx_freq: localRep.rx_freq,
      subtone_type: localRep.subtone_type,
      subtone_val: localRep.subtone_val,
      location: toEWKTPoint(lat, lon),
      elevation_masl: localRep.elevation_masl,
      organization: localRep.organization,
      operational_status: 'ACTIVE',
      created_by: localRep.created_by
    });

    showRepeaterForm = false;
    notify('Repetidora guardada offline y encolada para Supabase', 'success');
    renderRadioDirectory(container, { notify });
  });
}

function bindMeshEvents(container, { notify }) {
  container.querySelector('#btn-mesh-connect')?.addEventListener('click', async () => {
    try {
      const res = await bleMesh.connectNode();
      notify(`Nodo Mesh vinculado: ${res.nodeName}`, 'success');
      renderRadioDirectory(container, { notify });
    } catch (err) {
      notify(err.message, 'error');
    }
  });

  container.querySelector('#btn-mesh-disconnect')?.addEventListener('click', () => {
    bleMesh.disconnectNode();
    notify('Nodo Mesh desconectado', 'info');
    renderRadioDirectory(container, { notify });
  });

  container.querySelector('#btn-mesh-beacon')?.addEventListener('click', async () => {
    const entry = await bleMesh.sendPacket({
      type: 'POS',
      callsign: supabase.getUser()?.user_metadata?.callsign || 'LU-SENDA',
      message: 'Baliza OK'
    });
    notify(
      entry.transmitted
        ? `Baliza transmitida por LoRa (${entry.bytes} B)`
        : `Baliza generada offline (${entry.bytes} B) — vinculá un nodo BLE para emitir`,
      'success'
    );
    renderRadioDirectory(container, { notify });
  });

  container.querySelector('#btn-mesh-sos')?.addEventListener('click', async () => {
    const entry = await bleMesh.sendPacket({
      type: 'SOS',
      callsign: supabase.getUser()?.user_metadata?.callsign || 'SOS-SM',
      message: 'EMERGENCIA EN MONTAÑA - SOLICITO ASISTENCIA'
    });
    notify(
      entry.transmitted
        ? '¡Alerta SOS transmitida por radio Mesh!'
        : 'Paquete SOS generado en consola Mesh (vinculá un nodo BLE para transmitir por aire)',
      'warning'
    );
    renderRadioDirectory(container, { notify });
  });

  container.querySelector('#mesh-send-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const entry = await bleMesh.sendPacket({
      type: String(fd.get('type')),
      callsign: String(fd.get('callsign')),
      message: String(fd.get('message'))
    });
    notify(
      entry.transmitted
        ? `Paquete enviado por LoRa (${entry.bytes} bytes)`
        : `Paquete armado offline (${entry.bytes} bytes)`,
      'success'
    );
    renderRadioDirectory(container, { notify });
  });
}
