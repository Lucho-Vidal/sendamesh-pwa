/**
 * Vista Pública de Inicio (Home) para visitantes que aún no iniciaron sesión.
 * Presenta las capacidades de SendaMesh y ofrece acceso directo a registro/login e instalación PWA.
 */

import { supabase } from '../services/supabase-client.js';

export function renderHome(container, { openAuth, triggerInstall, navigateTo }) {
  const user = supabase.getUser();
  const isLoggedIn = Boolean(user);

  container.innerHTML = `
    <section class="view-section home-view">
      <div class="home-hero card">
        <div class="home-hero-badge">🏔️ PWA Offline-First · 100% Gratuita · Sin Publicidad</div>
        <h1 class="home-title">Tu copiloto colaborativo de senderos, radio VHF y red Mesh — incluso sin señal</h1>
        <p class="home-lead">
          <strong>SendaMesh</strong> reúne en una sola app liviana todo lo que necesitás en la montaña: mapas topográficos y satelitales descargables, navegación guiada sobre tracks <code>.GPX</code> con brújula y alerta de desvío, novedades comunitarias de agua y peligros, repetidoras VHF/LoRa y plan de rescate con QR offline.
        </p>

        <div class="home-cta-row">
          ${
            isLoggedIn
              ? `<button id="home-btn-enter" class="btn btn-primary">Ir a Senderos y Mapa →</button>`
              : `<button id="home-btn-login" class="btn btn-primary">Ingresar / Crear cuenta gratis</button>`
          }
          <button id="home-btn-install" class="btn btn-accent">📲 Instalar App en mi dispositivo</button>
        </div>

        ${
          !isLoggedIn
            ? `<p class="muted small" style="margin:4px 0 0">
                🔒 Para acceder al mapa offline, novedades comunitarias, directorio de radio, plan de marcha y logística necesitás iniciar sesión.
              </p>`
            : `<p class="muted small" style="margin:4px 0 0">
                ✅ Sesión activa como <strong>${user.user_metadata?.callsign || user.email}</strong>. Todas las herramientas están desbloqueadas.
              </p>`
        }
      </div>

      <div class="home-section-head">
        <h2 class="view-title" style="font-size:1.3rem">¿Qué incluye SendaMesh?</h2>
        <p class="view-subtitle">Diseñada para cuidar tu batería y funcionar cuando el teléfono pierde cobertura.</p>
      </div>

      <div class="card-grid">
        <article class="card home-feature-card">
          <div class="home-feat-icon">🗺️</div>
          <h3 class="card-title">Mapa Topográfico Offline &amp; Navegación GPX</h3>
          <p class="card-body muted">
            Descargá mapas OpenTopoMap/OSM por radio en km o a lo largo de tu track <code>.GPX</code>. Navegá con flecha de rumbo, brújula magnética, alerta de desvío (&gt; 45 m) y fotos de waypoints.
          </p>
        </article>

        <article class="card home-feature-card">
          <div class="home-feat-icon">🥾</div>
          <h3 class="card-title">Novedades de Sendero Comunitarias</h3>
          <p class="card-body muted">
            Consultá y reportá fuentes de agua, hielo, árboles caídos y campamentos con caducidad automática. Cargá reportes sin señal: se sincronizan solos al volver.
          </p>
        </article>

        <article class="card home-feature-card">
          <div class="home-feat-icon">📡</div>
          <h3 class="card-title">Radio VHF/UHF &amp; Red Mesh LoRa</h3>
          <p class="card-body muted">
            Directorio de repetidoras ordenadas por distancia y rumbo (TX, RX, Offset, CTCSS/DCS), guía para principiantes y enlace Bluetooth con nodos Meshtastic LoRa.
          </p>
        </article>

        <article class="card home-feature-card">
          <div class="home-feat-icon">⌚</div>
          <h3 class="card-title">GPS del Reloj BLE (Ahorro de Batería)</h3>
          <p class="card-body muted">
            Conectá tu reloj deportivo o nodo Mesh por Bluetooth (<code>0x1819</code>) o cargá coordenadas manuales para mantener apagado el chip GNSS del celular en travesías largas.
          </p>
        </article>

        <article class="card home-feature-card">
          <div class="home-feat-icon">🆘</div>
          <h3 class="card-title">Plan de Marcha, Dead-Drop y QR</h3>
          <p class="card-body muted">
            Registrá tu salida, horario límite de aviso y generá un código QR 100% offline para compartir tu ficha con familiares o guardaparques antes de perder señal.
          </p>
        </article>

        <article class="card home-feature-card">
          <div class="home-feat-icon">🎒</div>
          <h3 class="card-title">Logística y Checklist de Mochila</h3>
          <p class="card-body muted">
            Calculá tiempos reales de marcha (regla Munter), garrafas de gas por altura/nieve y armá tu mochila por categorías (botiquín, dormir, cocina) con peso automático.
          </p>
        </article>
      </div>

      <div class="card home-bottom-cta">
        <div>
          <h2 class="card-title">Hecha por y para la comunidad de montaña</h2>
          <p class="muted small" style="margin:4px 0 0">
            Sin suscripciones ni anuncios. Tus datos se guardan localmente en IndexedDB y se sincronizan de forma segura con Supabase cuando tenés internet.
          </p>
        </div>
        ${
          isLoggedIn
            ? `<button id="home-btn-enter-2" class="btn btn-primary">Abrir Mapa Offline</button>`
            : `<button id="home-btn-login-2" class="btn btn-primary">Crear cuenta / Iniciar sesión</button>`
        }
      </div>
    </section>
  `;

  container.querySelector('#home-btn-login')?.addEventListener('click', () => openAuth('trails'));
  container.querySelector('#home-btn-login-2')?.addEventListener('click', () => openAuth('trails'));
  container.querySelector('#home-btn-install')?.addEventListener('click', () => triggerInstall());
  container.querySelector('#home-btn-enter')?.addEventListener('click', () => navigateTo('trails'));
  container.querySelector('#home-btn-enter-2')?.addEventListener('click', () => navigateTo('map'));
}
