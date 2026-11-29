/**
 * Módulo 4: Logística de Marcha — Balística de tiempos (Munter/Naismith), Gas y Agua.
 */

/**
 * Calcula tiempo estimado de marcha en horas usando método Munter ajustado por carga.
 * @param {object} params
 * @param {number} params.distanceKm Distancia horizontal en km
 * @param {number} params.ascentM Desnivel positivo en metros
 * @param {number} params.descentM Desnivel negativo en metros
 * @param {number} params.packWeightKg Peso de mochila en kg
 * @param {'fast'|'moderate'|'conservative'} params.pace Ritmo del grupo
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

  // Regla Munter: el factor mayor + la mitad del menor
  const baseHours = Math.max(horizontalHrs, verticalHrs) + Math.min(horizontalHrs, verticalHrs) / 2;

  // Penalización por mochila pesada (> 10 kg suma ~1.5% por kg extra)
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
  cookingStyle = 'standard' // 'boil_only' | 'standard' | 'gourmet'
}) {
  const baseGramsPerPersonDay =
    {
      boil_only: 18,
      standard: 28,
      gourmet: 42
    }[cookingStyle] || 28;

  // Derretir nieve consume ~2.2x más combustible
  const snowMultiplier = meltSnow ? 2.15 : 1.0;
  // Altura (> 2500m) y frío reducen eficiencia
  const altMultiplier = Number(altitudeMasl) > 2500 ? 1.25 : Number(altitudeMasl) > 1500 ? 1.1 : 1.0;

  const rawGrams = Number(people) * Number(days) * baseGramsPerPersonDay * snowMultiplier * altMultiplier;
  // 15% margen de seguridad en montaña
  const totalGrams = Math.ceil(rawGrams * 1.15);

  return {
    totalGrams,
    canisters230g: Math.ceil(totalGrams / 230),
    canisters450g: Math.ceil(totalGrams / 450)
  };
}

export function renderLogistics(container) {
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

  function update() {
    const hike = calculateHikingTime(state);
    const fuel = calculateFuelNeeds(state);

    container.querySelector('#res-hike-time').textContent = hike.formatted;
    container.querySelector('#res-hike-water').textContent = `${hike.waterLitersRecommended} L / persona`;
    container.querySelector('#res-fuel-grams').textContent = `${fuel.totalGrams} g (incl. 15% reserva)`;
    container.querySelector('#res-fuel-cans').textContent = `${fuel.canisters230g} × 230g  ó  ${fuel.canisters450g} × 450g`;
  }

  container.innerHTML = `
    <section class="view-section">
      <div class="view-header">
        <div>
          <h1 class="view-title">Logística de Marcha</h1>
          <p class="view-subtitle">Estimador offline de tiempos de montaña (regla Munter), hidratación y combustible de anafe.</p>
        </div>
      </div>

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
              <input id="log-weight" type="number" step="1" min="0" max="40" value="${state.packWeightKg}" />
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
    </section>
  `;

  const bindNum = (id, key) => {
    container.querySelector(`#${id}`)?.addEventListener('input', (e) => {
      state[key] = Number(e.target.value) || 0;
      update();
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
    update();
  });
  container.querySelector('#log-cook')?.addEventListener('change', (e) => {
    state.cookingStyle = e.target.value;
    update();
  });
  container.querySelector('#log-snow')?.addEventListener('change', (e) => {
    state.meltSnow = e.target.checked;
    update();
  });

  update();
}
