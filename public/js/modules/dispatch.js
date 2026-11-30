/**
 * Módulo 3: Planes de Marcha, Dead-Drop y Generador de Código QR 100% Offline.
 */

import { db, STORES } from '../db/indexed-db.js';
import { syncEngine } from '../db/sync-engine.js';
import { supabase } from '../services/supabase-client.js';
import { gpsManager } from '../services/gps-manager.js';
import { generateUUID } from '../utils/geo.js';
import { generateQRSvg } from '../utils/qr-generator.js';

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function defaultDateTimeLocal(offsetHours) {
  const d = new Date(Date.now() + offsetHours * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatDeadDropCountdown(deadDropIso, status) {
  if (status === 'COMPLETED') return { text: 'Expedición finalizada con éxito', overdue: false };
  const diffMs = new Date(deadDropIso).getTime() - Date.now();
  if (diffMs <= 0) {
    const hrs = Math.max(1, Math.round(Math.abs(diffMs) / 3600000));
    return { text: `VENCIDO hace ${hrs} h — ACTIVAR PROTOCOLO`, overdue: true };
  }
  const hrs = Math.floor(diffMs / 3600000);
  const mins = Math.floor((diffMs % 3600000) / 60000);
  return { text: `Quedan ${hrs} h ${mins} min para el límite`, overdue: false };
}

function buildCompactRescuePayload(plan) {
  return [
    'SENDAMESH-PLAN',
    `EXP:${plan.expedition_name}`,
    `PAX:${plan.party_size}`,
    `CARPA:${(plan.tent_colors || []).join('/') || 'N/A'}`,
    `VHF:${plan.vhf_channel_primary || '150.395'}`,
    `DEAD:${new Date(plan.dead_drop_time).toISOString().slice(0, 16)}Z`,
    `ST:${plan.status}`
  ].join('|');
}

export async function renderDispatch(container, { notify }) {
  const plans = (await db.getAll(STORES.EXPEDITION_PLANS)).sort(
    (a, b) => new Date(b.created_at) - new Date(a.created_at)
  );
  const gps = gpsManager.getStatus().position;

  container.innerHTML = `
    <section class="view-section">
      <div class="view-header">
        <div>
          <h1 class="view-title">Plan de Marcha y Rescate</h1>
          <p class="view-subtitle">Registrá tu salida, horario límite (dead-drop) y generá un QR offline para guardaparques o familiares.</p>
        </div>
      </div>

      <details class="guide-box">
        <summary>ℹ️ ¿Qué es el Dead-Drop, cómo funciona el QR y quién puede ver mi Plan?</summary>
        <div class="guide-body">
          <ul>
            <li><strong>🔒 100% Privado (solo vos lo ves):</strong> tu Plan de Marcha se guarda en tu teléfono (offline) y se sincroniza en tu cuenta de Supabase protegido por seguridad RLS. <strong>Ningún otro usuario puede ver</strong> tus fechas de salida, dónde acampás ni tus notas médicas.</li>
            <li><strong>Dead-Drop (Hora límite):</strong> es la hora máxima en la que prometés avisar que bajaste bien. Si se cumple sin novedades, tu contacto de emergencia sabe que debe dar aviso a rescate.</li>
            <li><strong>Cómo compartirlo antes de salir:</strong> usá el <strong>Código QR Offline</strong> (para escanear en un puesto de guardaparques o mandar captura) o el botón <em>Copiar aviso SMS</em> para enviarlo por WhatsApp/SMS a tu familia o amigos antes de perder señal.</li>
            <li><strong>Al volver:</strong> marcá <em>✓ Llegué bien</em> para cerrar el plan.</li>
          </ul>
        </div>
      </details>

      <form id="dispatch-form" class="card form-card">
        <h2 class="card-title">Nuevo Plan de Marcha</h2>
        <div class="form-grid">
          <label class="field">
            <span>Nombre de la expedición / cumbre *</span>
            <input type="text" name="expedition_name" required placeholder="Ej. Travesía Laguna de los Tres — Paso Superior" />
          </label>
          <label class="field">
            <span>Cantidad de integrantes *</span>
            <input type="number" name="party_size" min="1" max="30" value="2" required />
          </label>
          <label class="field">
            <span>Colores de carpa (separados por coma)</span>
            <input type="text" name="tent_colors" placeholder="Naranja, Gris" value="Naranja" />
          </label>
          <label class="field">
            <span>Canal VHF / Mesh primario</span>
            <input type="text" name="vhf_channel_primary" value="150.395 MHz / LoRa" />
          </label>
          <label class="field">
            <span>Hora de inicio *</span>
            <input type="datetime-local" name="start_time" required value="${defaultDateTimeLocal(0)}" />
          </label>
          <label class="field">
            <span>Dead-Drop (Hora límite de aviso) *</span>
            <input type="datetime-local" name="dead_drop_time" required value="${defaultDateTimeLocal(12)}" />
          </label>
        </div>

        <label class="field">
          <span>Equipo clave / observaciones médicas</span>
          <input type="text" name="gear_notes" placeholder="Ej. 2 bolsas -10°C, anafe + 230g gas, grampones, botiquín, grupo 0+" />
        </label>

        <div class="form-actions">
          <button type="submit" class="btn btn-primary">Crear Plan y Generar QR Offline</button>
        </div>
      </form>

      <div class="card-grid">
        ${
          plans.length === 0
            ? `<div class="empty-state">Todavía no creaste ningún Plan de Marcha. Completá el formulario para generar tu ficha QR offline.</div>`
            : plans.map((plan) => renderPlanCard(plan)).join('')
        }
      </div>
    </section>
  `;

  container.querySelector('#dispatch-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const id = generateUUID();
    const user = supabase.getUser();
    const tentColors = String(fd.get('tent_colors') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const plan = {
      id,
      user_id: user?.id || '00000000-0000-0000-0000-000000000000',
      expedition_name: String(fd.get('expedition_name')).trim(),
      party_size: Number(fd.get('party_size') || 1),
      tent_colors: tentColors,
      gear_summary: { notes: String(fd.get('gear_notes') || '').trim() },
      start_time: new Date(String(fd.get('start_time'))).toISOString(),
      dead_drop_time: new Date(String(fd.get('dead_drop_time'))).toISOString(),
      route_geojson: {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [gps.lon, gps.lat] },
        properties: { start_label: gps.label }
      },
      vhf_channel_primary: String(fd.get('vhf_channel_primary') || '').trim(),
      status: 'EN_ROUTE',
      created_at: new Date().toISOString(),
      _synced: false
    };

    await db.put(STORES.EXPEDITION_PLANS, plan);

    if (user?.id) {
      const { _synced, ...remotePlan } = plan;
      await syncEngine.enqueue('expedition_plans', 'INSERT', remotePlan);
    }

    notify('Plan de marcha creado con código QR offline listo', 'success');
    renderDispatch(container, { notify });
  });

  // Botón marcar completado / seguro
  container.querySelectorAll('[data-complete-plan]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const plan = await db.get(STORES.EXPEDITION_PLANS, btn.dataset.completePlan);
      if (!plan) return;
      plan.status = 'COMPLETED';
      await db.put(STORES.EXPEDITION_PLANS, plan);
      if (supabase.getUser()?.id) {
        await syncEngine.enqueue('expedition_plans', 'UPDATE', { id: plan.id, status: 'COMPLETED' });
      }
      notify('¡Excelente! Plan marcado como FINALIZADO', 'success');
      renderDispatch(container, { notify });
    });
  });

  // Copiar texto de aviso para WhatsApp/SMS
  container.querySelectorAll('[data-copy-plan]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const plan = plans.find((p) => p.id === btn.dataset.copyPlan);
      if (!plan) return;
      const msg = `🏔️ PLAN DE MARCHA SENDAMESH\nExpedición: ${plan.expedition_name}\nIntegrantes: ${plan.party_size}\nCarpa: ${(plan.tent_colors || []).join(', ') || 'N/A'}\nRadio: ${plan.vhf_channel_primary}\nLímite Dead-Drop: ${new Date(plan.dead_drop_time).toLocaleString('es-AR')}\nEquipo: ${plan.gear_summary?.notes || 'Estándar'}`;
      await navigator.clipboard?.writeText(msg).catch(() => {});
      notify('Ficha de rescate copiada para WhatsApp / SMS', 'success');
    });
  });
}

function renderPlanCard(plan) {
  const countdown = formatDeadDropCountdown(plan.dead_drop_time, plan.status);
  const qrPayload = buildCompactRescuePayload(plan);
  const qrSvg = generateQRSvg(qrPayload, { pixelSize: 176 });

  return `
    <article class="card dispatch-card ${countdown.overdue ? 'severity-critical' : ''}">
      <div class="dispatch-split">
        <div class="dispatch-info">
          <div class="card-top-row">
            <span class="badge ${
              plan.status === 'COMPLETED'
                ? 'badge-forest'
                : countdown.overdue
                ? 'badge-critical'
                : 'badge-warning'
            }">${plan.status === 'COMPLETED' ? 'Completado' : countdown.overdue ? 'OVERDUE' : 'En Marcha'}</span>
            <span class="mono small">👥 ${plan.party_size} pax</span>
          </div>

          <h3 class="card-title">${escapeHtml(plan.expedition_name)}</h3>
          <p class="countdown-text ${countdown.overdue ? 'text-danger' : ''}">${countdown.text}</p>

          <dl class="kv-list">
            <div><dt>Carpa</dt><dd>${escapeHtml((plan.tent_colors || []).join(', ') || '—')}</dd></div>
            <div><dt>Radio</dt><dd class="mono">${escapeHtml(plan.vhf_channel_primary || '—')}</dd></div>
            <div><dt>Dead-Drop</dt><dd class="mono">${new Date(plan.dead_drop_time).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' })}</dd></div>
            ${plan.gear_summary?.notes ? `<div><dt>Equipo</dt><dd>${escapeHtml(plan.gear_summary.notes)}</dd></div>` : ''}
          </dl>

          <div class="action-row">
            ${
              plan.status !== 'COMPLETED'
                ? `<button class="btn btn-sm btn-primary" data-complete-plan="${plan.id}">✓ Llegué bien</button>`
                : ''
            }
            <button class="btn btn-sm btn-ghost" data-copy-plan="${plan.id}">Copiar aviso SMS</button>
          </div>
        </div>

        <div class="qr-box">
          ${qrSvg}
          <span class="muted small">QR Offline de Rescate</span>
        </div>
      </div>
    </article>
  `;
}
