/**
 * Módulo 5: Comunidad, Feedback / Propuestas de Features y Colaboraciones (Cafecito & Mercado Pago).
 */

import { APP_CONFIG } from '../config.js';
import { db, STORES } from '../db/indexed-db.js';
import { syncEngine } from '../db/sync-engine.js';
import { supabase } from '../services/supabase-client.js';
import { generateUUID } from '../utils/geo.js';

const VOTED_KEY = 'sendamesh_voted_feedback_v1';

const TYPE_META = {
  FEATURE_REQUEST: { label: 'Nueva Feature', icon: '✨', cls: 'badge-forest' },
  TRAIL_SUGGESTION: { label: 'Zona / Sendero', icon: '🗺️', cls: 'badge-water' },
  BUG: { label: 'Reporte de Error', icon: '🛠️', cls: 'badge-warning' },
  COMMENT: { label: 'Comentario', icon: '💬', cls: 'badge-neutral' }
};

const STATUS_META = {
  OPEN: 'En evaluación',
  PLANNED: 'Planificada',
  IN_PROGRESS: 'En desarrollo',
  SHIPPED: '¡Lanzada!'
};

let filterType = 'ALL';

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getVotedSet() {
  try {
    return new Set(JSON.parse(localStorage.getItem(VOTED_KEY) || '[]'));
  } catch {
    return new Set();
  }
}

function saveVotedSet(set) {
  try {
    localStorage.setItem(VOTED_KEY, JSON.stringify(Array.from(set)));
  } catch {
    // Ignorar
  }
}

export async function renderCommunity(container, { notify }) {
  const allItems = (await db.getAll(STORES.COMMUNITY_FEEDBACK)).sort(
    (a, b) => (b.votes || 0) - (a.votes || 0) || new Date(b.created_at) - new Date(a.created_at)
  );
  const votedSet = getVotedSet();
  const filtered = filterType === 'ALL' ? allItems : allItems.filter((i) => i.type === filterType);
  const sup = APP_CONFIG.SUPPORT;

  container.innerHTML = `
    <section class="view-section">
      <div class="view-header">
        <div>
          <h1 class="view-title">Comunidad &amp; Apoyo</h1>
          <p class="view-subtitle">Proponé nuevas funciones, votá ideas y ayudá a que SendaMesh siga siendo gratis y libre en la montaña.</p>
        </div>
      </div>

      <details class="guide-box">
        <summary>ℹ️ ¿Cómo funciona Comunidad y el Buzón de Cumbre?</summary>
        <div class="guide-body">
          <ul>
            <li><strong>Proponer mejoras:</strong> podés sugerir nuevas herramientas, pedir zonas/repetidoras o reportar errores incluso estando offline (se encolan para Supabase).</li>
            <li><strong>Votar ideas (▲):</strong> las propuestas con más votos se priorizan primero en las próximas actualizaciones de SendaMesh.</li>
            <li><strong>Colaboraciones:</strong> el proyecto es 100% gratuito y sin publicidad; cualquier aporte voluntario en Cafecito o Mercado Pago ayuda a sostener servidores y desarrollo.</li>
          </ul>
        </div>
      </details>

      <!-- SECCIÓN CREATIVA DE COLABORACIONES (CAFECITO & MERCADO PAGO) -->
      <div class="support-hero card">
        <div class="support-hero-header">
          <span class="support-eyebrow">🏔️ Proyecto independiente · 0% publicidad · 100% gratis</span>
          <h2 class="support-title">Mantené la Señal Viva en la Montaña</h2>
          <p class="support-copy">
            <strong>SendaMesh</strong> nació para que ningún montañista tenga que pagar suscripciones ni comerse avisos publicitarios cuando necesita una frecuencia VHF, un punto de agua o un enlace Mesh sin señal. Si la app te acompañó en una travesía, podés invitarnos algo para sostener el hosting, la base geoespacial y seguir sumando mejoras.
          </p>
        </div>

        <div class="support-tiers">
          <article class="tier-card">
            <div class="tier-icon">🧉</div>
            <h3 class="tier-name">Un Mate en el Sendero</h3>
            <p class="tier-desc">Aporte simbólico para cebar una ronda mientras programamos nuevas rutas y mejoras offline.</p>
            <a class="btn btn-primary btn-block" href="${escapeHtml(sup.CAFECITO_URL)}" target="_blank" rel="noopener noreferrer">
              Invitar en Cafecito ↗
            </a>
          </article>

          <article class="tier-card tier-featured">
            <div class="tier-tag">Más elegido</div>
            <div class="tier-icon">☕</div>
            <h3 class="tier-name">Café Caliente en el Refugio</h3>
            <p class="tier-desc">Ayuda directa para cubrir servidores de base de datos PostGIS y sincronización en Supabase.</p>
            <a class="btn btn-accent btn-block" href="${escapeHtml(sup.MERCADOPAGO_REFUGIO_URL)}" target="_blank" rel="noopener noreferrer">
              Aportar con Mercado Pago ↗
            </a>
          </article>

          <article class="tier-card">
            <div class="tier-icon">🔥</div>
            <h3 class="tier-name">Garrafa para los Servidores</h3>
            <p class="tier-desc">Sostiene un mes completo de infraestructura libre y pruebas con nodos LoRa / relojes GPS BLE.</p>
            <a class="btn btn-outline btn-block" href="${escapeHtml(sup.MERCADOPAGO_GARRAFA_URL)}" target="_blank" rel="noopener noreferrer">
              Colaborar en Mercado Pago ↗
            </a>
          </article>
        </div>

        <div class="alias-bar">
          <div>
            <span class="muted small">¿Preferís transferencia directa por Mercado Pago?</span>
            <div class="alias-value mono">
              Alias: <strong>${escapeHtml(sup.MERCADOPAGO_ALIAS)}</strong>
              <span class="muted small">(${escapeHtml(sup.MERCADOPAGO_TITULAR)})</span>
            </div>
          </div>
          <button id="btn-copy-alias" class="btn btn-sm btn-primary">Copiar Alias</button>
        </div>

        <div class="transparency-strip">
          <span><strong>¿A dónde va tu aporte?</strong></span>
          <span>☁️ Hosting Firebase + Base PostGIS Supabase</span>
          <span>📡 Pruebas de campo VHF &amp; LoRa Mesh</span>
          <span>🧭 Desarrollo libre sin paywalls</span>
        </div>
      </div>

      <!-- BUZÓN DE CUMBRE: FEEDBACK, FEATURES Y COMENTARIOS -->
      <div class="community-grid">
        <form id="feedback-form" class="card form-card">
          <h2 class="card-title">📮 Buzón de Cumbre — Proponé una mejora</h2>
          <p class="muted small">Funciona incluso sin señal: tu idea se guarda en el teléfono y sube a Supabase cuando volvés a tener internet.</p>

          <label class="field">
            <span>Tipo de aporte</span>
            <select name="type">
              <option value="FEATURE_REQUEST">✨ Proponer nueva feature</option>
              <option value="TRAIL_SUGGESTION">🗺️ Sugerir zona / repetidora / sendero</option>
              <option value="COMMENT">💬 Comentario o experiencia en montaña</option>
              <option value="BUG">🛠️ Reportar un problema</option>
            </select>
          </label>

          <label class="field">
            <span>Tu nombre o señal distintiva (Callsign)</span>
            <input type="text" name="author_name" maxlength="60" value="${escapeHtml(
              supabase.getUser()?.user_metadata?.callsign ||
                supabase.getUser()?.user_metadata?.full_name ||
                ''
            )}" placeholder="Ej. LU4-Andes o tu apodo" />
          </label>

          <label class="field">
            <span>Título corto *</span>
            <input type="text" name="title" maxlength="120" required placeholder="Ej. Modo brújula solar o alertas de viento" />
          </label>

          <label class="field">
            <span>Contanos tu idea o comentario *</span>
            <textarea name="description" rows="4" required placeholder="¿Cómo te ayudaría esto en una travesía?"></textarea>
          </label>

          <div class="form-actions">
            <button type="submit" class="btn btn-primary">Publicar en Comunidad</button>
          </div>
        </form>

        <div class="feedback-board">
          <div class="filter-bar">
            <button class="chip ${filterType === 'ALL' ? 'active' : ''}" data-fb-type="ALL">Todo (${allItems.length})</button>
            ${Object.entries(TYPE_META)
              .map(
                ([k, m]) => `
              <button class="chip ${filterType === k ? 'active' : ''}" data-fb-type="${k}">${m.icon} ${m.label}</button>
            `
              )
              .join('')}
          </div>

          <div class="feedback-list">
            ${
              filtered.length === 0
                ? `<div class="empty-state">Todavía no hay aportes en esta categoría. ¡Sé el primero en proponer algo!</div>`
                : filtered
                    .map((item) => {
                      const meta = TYPE_META[item.type] || TYPE_META.COMMENT;
                      const voted = votedSet.has(item.id);
                      return `
                  <article class="card feedback-card">
                    <div class="feedback-row">
                      <button
                        class="vote-btn ${voted ? 'voted' : ''}"
                        data-vote-id="${item.id}"
                        aria-label="Votar propuesta"
                        title="${voted ? 'Ya votaste esta idea' : 'Apoyar esta idea (+1)'}"
                      >
                        <span class="vote-arrow">▲</span>
                        <span class="vote-count mono">${item.votes || 1}</span>
                      </button>

                      <div class="feedback-content">
                        <div class="card-top-row">
                          <span class="badge ${meta.cls}">${meta.icon} ${meta.label}</span>
                          <div class="badge-group">
                            <span class="badge badge-neutral">${STATUS_META[item.status] || item.status}</span>
                            ${item._synced === false ? '<span class="badge badge-pending">Pendiente sync</span>' : ''}
                          </div>
                        </div>
                        <h3 class="card-title">${escapeHtml(item.title)}</h3>
                        <p class="card-body">${escapeHtml(item.description)}</p>
                        <span class="muted small">
                          Por <strong>${escapeHtml(item.author_name || 'Montañista')}</strong> · ${new Date(item.created_at).toLocaleDateString('es-AR')}
                        </span>
                      </div>
                    </div>
                  </article>
                `;
                    })
                    .join('')
            }
          </div>
        </div>
      </div>
    </section>
  `;

  // Copiar Alias MP
  container.querySelector('#btn-copy-alias')?.addEventListener('click', async () => {
    await navigator.clipboard?.writeText(sup.MERCADOPAGO_ALIAS).catch(() => {});
    notify(`¡Alias "${sup.MERCADOPAGO_ALIAS}" copiado! Gracias por apoyar a SendaMesh`, 'success');
  });

  // Filtros
  container.querySelectorAll('[data-fb-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      filterType = btn.dataset.fbType;
      renderCommunity(container, { notify });
    });
  });

  // Votar +1
  container.querySelectorAll('[data-vote-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.voteId;
      const set = getVotedSet();
      if (set.has(id)) {
        notify('Ya apoyaste esta propuesta', 'info');
        return;
      }
      const item = await db.get(STORES.COMMUNITY_FEEDBACK, id);
      if (!item) return;

      item.votes = (item.votes || 1) + 1;
      await db.put(STORES.COMMUNITY_FEEDBACK, item);
      set.add(id);
      saveVotedSet(set);

      await syncEngine.enqueue('increment_feedback_vote', 'RPC', { feedback_id: id });
      notify('¡Voto sumado! Gracias por ayudar a priorizar el roadmap', 'success');
      renderCommunity(container, { notify });
    });
  });

  // Nuevo feedback
  container.querySelector('#feedback-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const id = generateUUID();
    const user = supabase.getUser();

    const record = {
      id,
      type: String(fd.get('type')),
      title: String(fd.get('title')).trim(),
      description: String(fd.get('description')).trim(),
      author_name: String(fd.get('author_name') || '').trim() || 'Montañista',
      votes: 1,
      status: 'OPEN',
      created_at: new Date().toISOString(),
      user_id: user?.id || null,
      _synced: false
    };

    await db.put(STORES.COMMUNITY_FEEDBACK, record);
    const { _synced, ...remote } = record;
    await syncEngine.enqueue('community_feedback', 'INSERT', remote);

    notify('¡Gracias! Tu aporte quedó guardado y encolado para sincronizar', 'success');
    renderCommunity(container, { notify });
  });
}
