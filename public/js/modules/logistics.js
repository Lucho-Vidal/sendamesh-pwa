/**
 * Módulo 4: Logística de Marcha — Balística de tiempos (Munter/Naismith),
 * Calculadora de Gas/Agua y Checklist de Mochila por Categorías (Offline).
 */

const CHECKLIST_STORAGE_KEY = 'sendamesh_pack_checklist_v1';

export const PACK_CATEGORIES = [
  { id: 'sleep', label: '⛺ Dormir y Refugio' },
  { id: 'kitchen', label: '🔥 Cocina y Comida' },
  { id: 'firstaid', label: '🩹 Botiquín y Seguridad' },
  { id: 'clothing', label: '🧥 Indumentaria (Capas)' },
  { id: 'nav', label: '🧭 Navegación, Radio y Energía' }
];

export const DEFAULT_PACK_ITEMS = [
  // Dormir y Refugio
  { id: 'sl-1', cat: 'sleep', name: 'Carpa (cuerpo, cubretecho, varillas y estacas)', grams: 2200, checked: false, dayTrip: false },
  { id: 'sl-2', cat: 'sleep', name: 'Bolsa de dormir acorde a temperatura', grams: 1200, checked: false, dayTrip: false },
  { id: 'sl-3', cat: 'sleep', name: 'Aislante / colchoneta térmica', grams: 480, checked: false, dayTrip: false },
  { id: 'sl-4', cat: 'sleep', name: 'Bolsa seca impermeable para bolsa/ropa', grams: 90, checked: false, dayTrip: false },

  // Cocina y Comida
  { id: 'ki-1', cat: 'kitchen', name: 'Anafe / hornalla de montaña', grams: 120, checked: false, dayTrip: false },
  { id: 'ki-2', cat: 'kitchen', name: 'Bombona / garrafa de gas (230g o 450g)', grams: 380, checked: false, dayTrip: false },
  { id: 'ki-3', cat: 'kitchen', name: 'Olla / jarro metálico y tapa', grams: 240, checked: false, dayTrip: false },
  { id: 'ki-4', cat: 'kitchen', name: 'Encendedor + fósforos estancos', grams: 45, checked: false, dayTrip: true },
  { id: 'ki-5', cat: 'kitchen', name: 'Cubiertos / navaja multiuso', grams: 95, checked: false, dayTrip: true },
  { id: 'ki-6', cat: 'kitchen', name: 'Comida de marcha + raciones principales', grams: 1400, checked: false, dayTrip: true },
  { id: 'ki-7', cat: 'kitchen', name: 'Comida extra de emergencia (1 día)', grams: 350, checked: false, dayTrip: true },
  { id: 'ki-8', cat: 'kitchen', name: 'Botellas / bolsa de hidratación (mín. 2 L)', grams: 200, checked: false, dayTrip: true },
  { id: 'ki-9', cat: 'kitchen', name: 'Filtro de agua o pastillas potabilizadoras', grams: 85, checked: false, dayTrip: true },
  { id: 'ki-10', cat: 'kitchen', name: 'Bolsas resistentes para bajar residuos', grams: 40, checked: false, dayTrip: true },

  // Botiquín y Seguridad
  { id: 'fa-1', cat: 'firstaid', name: 'Gasas estériles, vendas y cinta hipoalergénica', grams: 110, checked: false, dayTrip: true },
  { id: 'fa-2', cat: 'firstaid', name: 'Antiséptico, curitas y apósitos para ampollas', grams: 90, checked: false, dayTrip: true },
  { id: 'fa-3', cat: 'firstaid', name: 'Analgésicos, antiinflamatorios y medicación personal', grams: 60, checked: false, dayTrip: true },
  { id: 'fa-4', cat: 'firstaid', name: 'Manta térmica de emergencia', grams: 65, checked: false, dayTrip: true },
  { id: 'fa-5', cat: 'firstaid', name: 'Linterna frontal + pilas de repuesto', grams: 120, checked: false, dayTrip: true },
  { id: 'fa-6', cat: 'firstaid', name: 'Silbato de emergencia', grams: 15, checked: false, dayTrip: true },
  { id: 'fa-7', cat: 'firstaid', name: 'Protector solar FPS 50+ y bálsamo labial', grams: 90, checked: false, dayTrip: true },

  // Indumentaria
  { id: 'cl-1', cat: 'clothing', name: 'Primera piel térmica respirable', grams: 220, checked: false, dayTrip: true },
  { id: 'cl-2', cat: 'clothing', name: 'Abrigo intermedio (polar o campera de pluma)', grams: 420, checked: false, dayTrip: true },
  { id: 'cl-3', cat: 'clothing', name: 'Campera impermeable / cortaviento', grams: 380, checked: false, dayTrip: true },
  { id: 'cl-4', cat: 'clothing', name: 'Medias de trekking de recambio', grams: 90, checked: false, dayTrip: true },
  { id: 'cl-5', cat: 'clothing', name: 'Gorro de abrigo, buff y guantes', grams: 140, checked: false, dayTrip: true },
  { id: 'cl-6', cat: 'clothing', name: 'Bastones de trekking', grams: 480, checked: false, dayTrip: true },

  // Navegación, Radio y Energía
  { id: 'nv-1', cat: 'nav', name: 'Celular con SendaMesh + mapa offline descargado', grams: 210, checked: false, dayTrip: true },
  { id: 'nv-2', cat: 'nav', name: 'Reloj GPS / Brújula física', grams: 75, checked: false, dayTrip: true },
  { id: 'nv-3', cat: 'nav', name: 'Powerbank + cable USB', grams: 260, checked: false, dayTrip: true },
  { id: 'nv-4', cat: 'nav', name: 'Radio VHF / Nodo Mesh LoRa cargado', grams: 240, checked: false, dayTrip: true },
  { id: 'nv-5', cat: 'nav', name: 'DNI, seguro de montaña y efectivo', grams: 30, checked: false, dayTrip: true }
];

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function loadChecklist() {
  try {
    const raw = localStorage.getItem(CHECKLIST_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    // Usar valores por defecto
  }
  return DEFAULT_PACK_ITEMS.map((item) => ({ ...item }));
}

function saveChecklist(items) {
  try {
    localStorage.setItem(CHECKLIST_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignorar
  }
}

/**
 * Resume el estado del checklist: cantidad marcada, porcentaje y peso total en kg.
 */
export function summarizeChecklist(items) {
  const total = items.length;
  let checkedCount = 0;
  let checkedGrams = 0;
  const byCategory = {};

  for (const item of items) {
    if (!byCategory[item.cat]) {
      byCategory[item.cat] = { total: 0, checked: 0, grams: 0 };
    }
    byCategory[item.cat].total += 1;
    if (item.checked) {
      checkedCount += 1;
      const g = Math.max(0, Number(item.grams) || 0);
      checkedGrams += g;
      byCategory[item.cat].checked += 1;
      byCategory[item.cat].grams += g;
    }
  }

  return {
    total,
    checkedCount,
    percent: total > 0 ? Math.round((checkedCount / total) * 100) : 0,
    checkedGrams,
    checkedKg: Number((checkedGrams / 1000).toFixed(2)),
    byCategory
  };
}

/**
 * Calcula tiempo estimado de marcha en horas usando método Munter ajustado por carga.
 */
export function calculateHikingTime({
  distanceKm = 0,
  ascentM = 0,
  descentM = 0,
  packWeightKg = 8,
  pace = 'moderate'
}) {
  const paceRate = {
    fast: { kmh: 4.8, upMh: 500, downMh: 800 },
    moderate: { kmh: 3.8, upMh: 400, downMh: 650 },
    conservative: { kmh: 3.0, upMh: 300, downMh: 500 }
  }[pace] || { kmh: 3.8, upMh: 400, downMh: 650 };

  const horizontalHrs = Math.max(0, Number(distanceKm)) / paceRate.kmh;
  const verticalHrs =
    Math.max(0, Number(ascentM)) / paceRate.upMh +
    Math.max(0, Number(descentM)) / paceRate.downMh;

  const baseHours = Math.max(horizontalHrs, verticalHrs) + Math.min(horizontalHrs, verticalHrs) / 2;
  const extraKg = Math.max(0, Number(packWeightKg) - 10);
  const weightMultiplier = 1 + extraKg * 0.015;
  const totalHours = baseHours * weightMultiplier;

  const hours = Math.floor(totalHours);
  const minutes = Math.round((totalHours - hours) * 60);

  return {
    totalHours: Number(totalHours.toFixed(2)),
    formatted: `${hours} h ${String(minutes).padStart(2, '0')} min`,
    waterLitersRecommended: Number((totalHours * 0.55 + (Number(ascentM) > 800 ? 0.5 : 0)).toFixed(1))
  };
}

/**
 * Calcula gramos de gas butano/propano necesarios y garrafas recomendadas.
 */
export function calculateFuelNeeds({
  people = 2,
  days = 3,
  meltSnow = false,
  altitudeMasl = 1200,
  cookingStyle = 'standard'
}) {
  const baseGramsPerPersonDay =
    {
      boil_only: 18,
      standard: 28,
      gourmet: 42
    }[cookingStyle] || 28;

  const snowMultiplier = meltSnow ? 2.15 : 1.0;
  const altMultiplier = Number(altitudeMasl) > 2500 ? 1.25 : Number(altitudeMasl) > 1500 ? 1.1 : 1.0;

  const rawGrams = Number(people) * Number(days) * baseGramsPerPersonDay * snowMultiplier * altMultiplier;
  const totalGrams = Math.ceil(rawGrams * 1.15);

  return {
    totalGrams,
    canisters230g: Math.ceil(totalGrams / 230),
    canisters450g: Math.ceil(totalGrams / 450)
  };
}

export function renderLogistics(container, { notify } = {}) {
  const state = {
    distanceKm: 14,
    ascentM: 820,
    descentM: 820,
    packWeightKg: 11,
    pace: 'moderate',
    people: 2,
    days: 3,
    altitudeMasl: 1400,
    cookingStyle: 'standard',
    meltSnow: false
  };

  let checklistItems = loadChecklist();

  function updateCalculators() {
    const hike = calculateHikingTime(state);
    const fuel = calculateFuelNeeds(state);

    container.querySelector('#res-hike-time').textContent = hike.formatted;
    container.querySelector('#res-hike-water').textContent = `${hike.waterLitersRecommended} L / persona`;
    container.querySelector('#res-fuel-grams').textContent = `${fuel.totalGrams} g (incl. 15% reserva)`;
    container.querySelector('#res-fuel-cans').textContent = `${fuel.canisters230g} × 230g  ó  ${fuel.canisters450g} × 450g`;
  }

  function renderChecklistSection() {
    const summary = summarizeChecklist(checklistItems);
    const host = container.querySelector('#pack-checklist-host');
    if (!host) return;

    host.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">🎒 Checklist de Mochila por Categoría</h2>
            <p class="muted small">Se guarda automáticamente en tu dispositivo para chequear antes de salir.</p>
          </div>
          <div class="action-row" style="gap:6px">
            <button id="btn-preset-day" class="btn btn-xs btn-ghost">Solo salida por el día</button>
            <button id="btn-preset-camp" class="btn btn-xs btn-ghost">Marcar travesía completa</button>
            <button id="btn-preset-clear" class="btn btn-xs btn-outline">Desmarcar todo</button>
          </div>
        </div>

        <div class="result-panel">
          <div>
            <span class="result-label">Progreso de armado</span>
            <strong class="result-value mono">${summary.checkedCount} / ${summary.total} ítems (${summary.percent}%)</strong>
          </div>
          <div>
            <span class="result-label">Peso estimado en mochila</span>
            <strong class="result-value mono">${summary.checkedKg.toFixed(2)} kg</strong>
          </div>
        </div>

        <div class="progress-track">
          <div class="progress-bar" style="width:${summary.percent}%"></div>
        </div>

        <div class="action-row">
          <button id="btn-apply-pack-weight" class="btn btn-sm btn-primary" ${summary.checkedKg <= 0 ? 'disabled' : ''}>
            ⚖️ Usar ${summary.checkedKg.toFixed(1)} kg en Calculadora de Marcha
          </button>
        </div>

        <div class="checklist-categories">
          ${PACK_CATEGORIES.map((cat) => {
            const catItems = checklistItems.filter((i) => i.cat === cat.id);
            const st = summary.byCategory[cat.id] || { total: 0, checked: 0, grams: 0 };
            return `
              <details class="checklist-cat" open>
                <summary class="checklist-cat-head">
                  <span><strong>${cat.label}</strong></span>
                  <span class="mono small muted">${st.checked}/${st.total} · ${(st.grams / 1000).toFixed(2)} kg</span>
                </summary>
                <div class="checklist-items">
                  ${catItems
                    .map(
                      (item) => `
                    <div class="checklist-item ${item.checked ? 'is-checked' : ''}">
                      <label class="checklist-label">
                        <input type="checkbox" data-check-item="${item.id}" ${item.checked ? 'checked' : ''} />
                        <span>${escapeHtml(item.name)}</span>
                      </label>
                      <div class="checklist-item-meta mono small">
                        <span>${item.grams ? `${item.grams} g` : '—'}</span>
                        ${
                          item.custom
                            ? `<button class="btn btn-xs btn-ghost" data-del-item="${item.id}" title="Eliminar ítem">✕</button>`
                            : ''
                        }
                      </div>
                    </div>
                  `
                    )
                    .join('')}
                </div>
              </details>
            `;
          }).join('')}
        </div>

        <form id="custom-pack-item-form" class="custom-item-row">
          <input type="text" name="name" required placeholder="+ Agregar ítem propio (ej. Grampones, Mate...)" />
          <select name="cat">
            ${PACK_CATEGORIES.map((c) => `<option value="${c.id}">${c.label}</option>`).join('')}
          </select>
          <input type="number" name="grams" min="0" max="15000" step="10" placeholder="Peso (g)" />
          <button type="submit" class="btn btn-sm btn-primary">Agregar</button>
        </form>
      </div>
    `;

    // Bind eventos del checklist
    host.querySelectorAll('[data-check-item]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const target = checklistItems.find((i) => i.id === cb.dataset.checkItem);
        if (!target) return;
        target.checked = cb.checked;
        saveChecklist(checklistItems);
        renderChecklistSection();
      });
    });

    host.querySelectorAll('[data-del-item]').forEach((btn) => {
      btn.addEventListener('click', () => {
        checklistItems = checklistItems.filter((i) => i.id !== btn.dataset.delItem);
        saveChecklist(checklistItems);
        renderChecklistSection();
      });
    });

    host.querySelector('#btn-preset-day')?.addEventListener('click', () => {
      checklistItems.forEach((i) => {
        i.checked = Boolean(i.dayTrip);
      });
      saveChecklist(checklistItems);
      renderChecklistSection();
      notify?.('Checklist ajustado a Salida por el día', 'info');
    });

    host.querySelector('#btn-preset-camp')?.addEventListener('click', () => {
      checklistItems.forEach((i) => {
        i.checked = true;
      });
      saveChecklist(checklistItems);
      renderChecklistSection();
      notify?.('Todos los ítems de travesía con carpa marcados', 'info');
    });

    host.querySelector('#btn-preset-clear')?.addEventListener('click', () => {
      checklistItems.forEach((i) => {
        i.checked = false;
      });
      saveChecklist(checklistItems);
      renderChecklistSection();
      notify?.('Checklist reiniciado para tu próxima salida', 'info');
    });

    host.querySelector('#btn-apply-pack-weight')?.addEventListener('click', () => {
      const s = summarizeChecklist(checklistItems);
      const rounded = Number(s.checkedKg.toFixed(1));
      state.packWeightKg = rounded;
      const weightInput = container.querySelector('#log-weight');
      if (weightInput) weightInput.value = rounded;
      updateCalculators();
      notify?.(`Peso de mochila (${rounded} kg) aplicado a la calculadora de marcha`, 'success');
    });

    host.querySelector('#custom-pack-item-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const name = String(fd.get('name') || '').trim();
      if (!name) return;
      checklistItems.push({
        id: `custom-${Date.now()}`,
        cat: String(fd.get('cat') || 'nav'),
        name,
        grams: Math.max(0, Number(fd.get('grams') || 0)),
        checked: true,
        dayTrip: true,
        custom: true
      });
      saveChecklist(checklistItems);
      renderChecklistSection();
      notify?.(`"${name}" agregado a tu mochila`, 'success');
    });
  }

  container.innerHTML = `
    <section class="view-section">
      <div class="view-header">
        <div>
          <h1 class="view-title">Logística y Armado de Mochila</h1>
          <p class="view-subtitle">Estimador offline de tiempos (regla Munter), consumo de gas y checklist completo por categoría.</p>
        </div>
      </div>

      <details class="guide-box">
        <summary>ℹ️ ¿Cómo usar Logística y el Checklist de Mochila?</summary>
        <div class="guide-body">
          <ul>
            <li><strong>Calculadora de Marcha:</strong> ingresá distancia y desnivel para estimar horas reales de caminata y agua recomendada (usa regla alpina Munter ajustada al peso de tu mochila).</li>
            <li><strong>Calculadora de Gas:</strong> calcula cuántas bombonas/garrafas de 230g o 450g llevar según días, personas, altura y si vas a derretir nieve.</li>
            <li><strong>Checklist de Mochila:</strong> tildá cada elemento por categoría; SendaMesh suma el peso total y te permite enviarlo con un botón a la calculadora de marcha.</li>
          </ul>
        </div>
      </details>

      <div class="two-col-grid">
        <div class="card">
          <h2 class="card-title">⏱️ Calculadora de Marcha y Agua</h2>
          <div class="form-grid">
            <label class="field">
              <span>Distancia total (km)</span>
              <input id="log-dist" type="number" step="0.5" min="0" value="${state.distanceKm}" />
            </label>
            <label class="field">
              <span>Desnivel positivo (m+)</span>
              <input id="log-up" type="number" step="50" min="0" value="${state.ascentM}" />
            </label>
            <label class="field">
              <span>Desnivel negativo (m-)</span>
              <input id="log-down" type="number" step="50" min="0" value="${state.descentM}" />
            </label>
            <label class="field">
              <span>Peso mochila (kg)</span>
              <input id="log-weight" type="number" step="0.5" min="0" max="40" value="${state.packWeightKg}" />
            </label>
            <label class="field">
              <span>Ritmo del grupo</span>
              <select id="log-pace">
                <option value="fast">Rápido / Trail</option>
                <option value="moderate" selected>Moderado (Travesía)</option>
                <option value="conservative">Conservador / Grupo grande</option>
              </select>
            </label>
          </div>

          <div class="result-panel">
            <div>
              <span class="result-label">Tiempo estimado de marcha</span>
              <strong id="res-hike-time" class="result-value mono">—</strong>
            </div>
            <div>
              <span class="result-label">Agua sugerida en jornada</span>
              <strong id="res-hike-water" class="result-value mono">—</strong>
            </div>
          </div>
        </div>

        <div class="card">
          <h2 class="card-title">🔥 Calculadora de Gas (Anafe)</h2>
          <div class="form-grid">
            <label class="field">
              <span>Integrantes</span>
              <input id="log-people" type="number" min="1" max="20" value="${state.people}" />
            </label>
            <label class="field">
              <span>Días de travesía</span>
              <input id="log-days" type="number" min="1" max="30" value="${state.days}" />
            </label>
            <label class="field">
              <span>Altura media campamento (msnm)</span>
              <input id="log-alt" type="number" step="100" min="0" max="7000" value="${state.altitudeMasl}" />
            </label>
            <label class="field">
              <span>Estilo de cocina</span>
              <select id="log-cook">
                <option value="boil_only">Solo hervir agua (liofilizados/mate)</option>
                <option value="standard" selected>Estándar (fideos, sopas, infusiones)</option>
                <option value="gourmet">Cocción larga (guisos, legumbres)</option>
              </select>
            </label>
          </div>

          <label class="checkbox-field">
            <input id="log-snow" type="checkbox" />
            <span>❄️ Necesitamos derretir nieve para obtener agua (+115% gas)</span>
          </label>

          <div class="result-panel">
            <div>
              <span class="result-label">Gas neto estimado</span>
              <strong id="res-fuel-grams" class="result-value mono">—</strong>
            </div>
            <div>
              <span class="result-label">Garrafas recomendadas</span>
              <strong id="res-fuel-cans" class="result-value mono">—</strong>
            </div>
          </div>
        </div>
      </div>

      <div id="pack-checklist-host"></div>
    </section>
  `;

  const bindNum = (id, key) => {
    container.querySelector(`#${id}`)?.addEventListener('input', (e) => {
      state[key] = Number(e.target.value) || 0;
      updateCalculators();
    });
  };

  bindNum('log-dist', 'distanceKm');
  bindNum('log-up', 'ascentM');
  bindNum('log-down', 'descentM');
  bindNum('log-weight', 'packWeightKg');
  bindNum('log-people', 'people');
  bindNum('log-days', 'days');
  bindNum('log-alt', 'altitudeMasl');

  container.querySelector('#log-pace')?.addEventListener('change', (e) => {
    state.pace = e.target.value;
    updateCalculators();
  });
  container.querySelector('#log-cook')?.addEventListener('change', (e) => {
    state.cookingStyle = e.target.value;
    updateCalculators();
  });
  container.querySelector('#log-snow')?.addEventListener('change', (e) => {
    state.meltSnow = e.target.checked;
    updateCalculators();
  });

  updateCalculators();
  renderChecklistSection();
}
