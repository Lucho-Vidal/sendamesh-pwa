/**
 * SendaMesh — Controlador Principal (Router, Instalador PWA, Auto-Update SW,
 * Selector de GPS Reloj BLE / Celular y Autenticación Supabase).
 */

import { db, STORES } from './db/indexed-db.js';
import { ensureSeedData } from './db/seed-data.js';
import { syncEngine } from './db/sync-engine.js';
import { supabase } from './services/supabase-client.js';
import { gpsManager } from './services/gps-manager.js';
import { formatCoords } from './utils/geo.js';
import { parseGPX } from './utils/gpx-parser.js';
import { renderHome } from './modules/home.js';
import { renderTrailReports } from './modules/trail-reports.js';
import { renderOfflineMap, setPendingMapFocus } from './modules/offline-map.js';
import { renderRadioDirectory } from './modules/radio-directory.js';
import { renderDispatch } from './modules/dispatch.js';
import { renderLogistics } from './modules/logistics.js';
import { renderCommunity } from './modules/community.js';

const ROUTES = {
  home: renderHome,
  trails: renderTrailReports,
  map: renderOfflineMap,
  radio: renderRadioDirectory,
  dispatch: renderDispatch,
  logistics: renderLogistics,
  community: renderCommunity
};

const PUBLIC_ROUTES = new Set(['home']);

let currentRoute = 'home';
let deferredInstallPrompt = null;
let waitingSW = null;

// --- Toast helper ---
function notify(message, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

// --- Modal helpers ---
function openModal(html, onMount) {
  const backdrop = document.getElementById('modal-backdrop');
  const dialog = document.getElementById('modal-dialog');
  dialog.innerHTML = html;
  backdrop.hidden = false;
  if (onMount) onMount(dialog);
}

function closeModal() {
  const backdrop = document.getElementById('modal-backdrop');
  backdrop.hidden = true;
}

// --- Router con protección de rutas ---
async function navigate(route) {
  const requested = ROUTES[route] ? route : 'home';
  const isLoggedIn = Boolean(supabase.getUser());

  if (!PUBLIC_ROUTES.has(requested) && !isLoggedIn) {
    currentRoute = 'home';
    if (window.location.hash !== '#home') {
      window.history.replaceState(null, '', '#home');
    }
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.route === 'home');
    });
    const view = document.getElementById('app-view');
    await ROUTES.home(view, {
      notify,
      openAuth: (target) => openAuthModal(target),
      triggerInstall: () => document.getElementById('btn-install-pwa')?.click(),
      navigateTo: (r) => navigate(r)
    });
    notify('Iniciá sesión para acceder a las herramientas de SendaMesh', 'info');
    openAuthModal(requested);
    return;
  }

  currentRoute = requested;
  if (window.location.hash !== `#${currentRoute}`) {
    window.history.replaceState(null, '', `#${currentRoute}`);
  }

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.route === currentRoute);
  });

  const view = document.getElementById('app-view');
  await ROUTES[currentRoute](view, {
    notify,
    openAuth: (target) => openAuthModal(target),
    triggerInstall: () => document.getElementById('btn-install-pwa')?.click(),
    navigateTo: (r) => navigate(r)
  });
}

// --- Service Worker + Auto-Update cuando hay internet ---
async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;

  try {
    const reg = await navigator.serviceWorker.register('/sw.js');

    const promptUpdate = (sw) => {
      waitingSW = sw;
      const banner = document.getElementById('update-banner');
      if (banner) banner.hidden = false;
    };

    if (reg.waiting) promptUpdate(reg.waiting);

    reg.addEventListener('updatefound', () => {
      const installing = reg.installing;
      if (!installing) return;
      installing.addEventListener('statechange', () => {
        if (installing.state === 'installed' && navigator.serviceWorker.controller) {
          promptUpdate(installing);
        }
      });
    });

    // Buscar actualizaciones de la app cada vez que vuelva internet
    window.addEventListener('online', () => {
      reg.update().catch(() => {});
    });

    // Chequeo inmediato si hay conexión
    if (navigator.onLine) {
      reg.update().catch(() => {});
    }

    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!refreshing) {
        refreshing = true;
        window.location.reload();
      }
    });

    document.getElementById('btn-apply-update')?.addEventListener('click', () => {
      if (waitingSW) {
        waitingSW.postMessage({ type: 'SKIP_WAITING' });
      } else {
        window.location.reload();
      }
    });
  } catch (err) {
    console.warn('No se pudo registrar el Service Worker:', err);
  }
}

// --- Botón Instalador PWA ---
function setupPWAInstaller() {
  const installBtn = document.getElementById('btn-install-pwa');
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

  if (isStandalone && installBtn) {
    installBtn.hidden = true;
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (installBtn) {
      installBtn.hidden = false;
      installBtn.textContent = '📲 Instalar App';
    }
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    if (installBtn) installBtn.hidden = true;
    notify('¡SendaMesh instalada! Ya podés abrirla offline desde tu pantalla de inicio.', 'success');
  });

  installBtn?.addEventListener('click', async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const { outcome } = await deferredInstallPrompt.userChoice;
      if (outcome === 'accepted') {
        notify('Instalando SendaMesh...', 'success');
      }
      deferredInstallPrompt = null;
      return;
    }

    // Guía visual para iOS Safari o navegadores sin beforeinstallprompt
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
    openModal(
      `
      <div class="card-header">
        <h2 class="card-title">📲 Instalar SendaMesh en tu dispositivo</h2>
        <button class="btn btn-xs btn-ghost" data-close-modal>✕</button>
      </div>
      <p class="card-body">
        Instalá <strong>SendaMesh</strong> como aplicación nativa para acceder 100% sin señal en la montaña, a pantalla completa y con todos los datos guardados en el dispositivo.
      </p>
      ${
        isIOS
          ? `<ol class="small">
              <li>Tocá el botón <strong>Compartir</strong> (cuadro con flecha hacia arriba) en Safari.</li>
              <li>Deslizá hacia abajo y elegí <strong>"Agregar a inicio"</strong>.</li>
              <li>Confirmá con <strong>Agregar</strong>.</li>
            </ol>`
          : `<ol class="small">
              <li>Abrí el menú del navegador (<strong>⋮</strong> arriba a la derecha en Chrome/Edge/Brave).</li>
              <li>Seleccioná <strong>"Instalar aplicación"</strong> o <strong>"Agregar a la pantalla principal"</strong>.</li>
              <li>¡Listo! La app se actualizará sola cuando vuelvas a tener internet.</li>
            </ol>`
      }
      <div class="form-actions">
        <button class="btn btn-primary btn-block" data-close-modal>Entendido</button>
      </div>
    `,
      (dlg) => {
        dlg.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', closeModal));
      }
    );
  });
}

// --- Modal de Fuente GPS (Ahorro de Batería con Reloj BLE) ---
function openGPSModal() {
  const st = gpsManager.getStatus();
  const modeMeta = [
    {
      id: 'watch_ble',
      title: '⌚ Reloj / GPS Externo vía Bluetooth (BLE)',
      desc: 'Usa el GPS de tu reloj (servicio BLE 0x1819) o nodo Mesh LoRa. Mantiene apagado el GPS del celular para máximo ahorro de batería.'
    },
    {
      id: 'manual',
      title: '🧭 Manual desde pantalla del reloj (0% batería GPS)',
      desc: 'Ideal para relojes Garmin/Coros/Suunto/Apple Watch: ingresás lat/lon leídas del reloj sin activar el GNSS del teléfono.'
    },
    {
      id: 'phone_eco',
      title: '🔋 GPS del Celular — Modo Eco',
      desc: 'Usa lecturas cacheadas y baja precisión para reducir consumo energético.'
    },
    {
      id: 'phone_high',
      title: '📍 GPS del Celular — Alta Precisión',
      desc: 'Activa el chip GNSS interno del teléfono (mayor consumo de batería).'
    }
  ];

  openModal(
    `
    <div class="card-header">
      <h2 class="card-title">⌚ Fuente GPS y Ahorro de Batería</h2>
      <button class="btn btn-xs btn-ghost" data-close-modal>✕</button>
    </div>

    <div class="hint-box mono">
      Posición actual: <strong>${formatCoords(st.position.lat, st.position.lon, 4)}</strong><br/>
      Altura: ${st.position.elevation || '—'} msnm · Fuente: ${st.position.label}
    </div>

    <div class="gps-option-list">
      ${modeMeta
        .map(
          (m) => `
        <div class="gps-option ${st.mode === m.id ? 'active' : ''}" data-select-gps="${m.id}">
          <div>
            <strong>${m.title}</strong>
            <div class="muted small">${m.desc}</div>
          </div>
          <span>${st.mode === m.id ? '✓' : ''}</span>
        </div>
      `
        )
        .join('')}
    </div>

    <div class="action-row">
      ${
        st.bleConnected
          ? `<button id="btn-ble-watch-disconnect" class="btn btn-sm btn-outline">Desconectar ${st.bleDeviceName}</button>`
          : `<button id="btn-ble-watch-connect" class="btn btn-sm btn-primary">🔗 Vincular Reloj BLE (0x1819)</button>`
      }
      <button id="btn-phone-gps-now" class="btn btn-sm btn-ghost">Actualizar lectura ahora</button>
    </div>

    <form id="manual-gps-form" class="form-card" style="padding-top:8px; border-top:1px solid var(--border)">
      <span class="small"><strong>Ingresar coordenadas manuales (leídas del reloj)</strong></span>
      <div class="form-grid" style="margin-top:8px">
        <label class="field">
          <span>Latitud</span>
          <input type="number" step="0.000001" name="lat" value="${st.position.lat}" required />
        </label>
        <label class="field">
          <span>Longitud</span>
          <input type="number" step="0.000001" name="lon" value="${st.position.lon}" required />
        </label>
        <label class="field">
          <span>Altura (msnm)</span>
          <input type="number" name="elevation" value="${st.position.elevation || ''}" />
        </label>
      </div>
      <div class="form-actions" style="margin-top:10px">
        <button type="submit" class="btn btn-sm btn-primary">Guardar coordenadas del reloj</button>
      </div>
    </form>
  `,
    (dlg) => {
      dlg.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', closeModal));

      dlg.querySelectorAll('[data-select-gps]').forEach((el) => {
        el.addEventListener('click', () => {
          gpsManager.setMode(el.dataset.selectGps);
          notify('Modo GPS actualizado', 'success');
          openGPSModal();
        });
      });

      dlg.querySelector('#btn-ble-watch-connect')?.addEventListener('click', async () => {
        try {
          const res = await gpsManager.connectWatchBLE();
          notify(`Reloj GPS vinculado: ${res.name} (ahorro de batería activo)`, 'success');
          openGPSModal();
        } catch (err) {
          notify(err.message, 'error');
        }
      });

      dlg.querySelector('#btn-ble-watch-disconnect')?.addEventListener('click', () => {
        gpsManager.disconnectWatchBLE();
        notify('Reloj BLE desconectado', 'info');
        openGPSModal();
      });

      dlg.querySelector('#btn-phone-gps-now')?.addEventListener('click', async () => {
        try {
          const pos = await gpsManager.getCurrentPosition({ forceRefresh: true });
          notify(`Posición actualizada (${pos.label})`, 'success');
          openGPSModal();
        } catch (err) {
          notify(err.message, 'error');
        }
      });

      dlg.querySelector('#manual-gps-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        gpsManager.setMode('manual');
        gpsManager.setManualPosition(fd.get('lat'), fd.get('lon'), fd.get('elevation'), 'Reloj (Manual)');
        notify('Coordenadas del reloj guardadas (0% gasto GPS celular)', 'success');
        closeModal();
      });
    }
  );
}

// --- Modal de Cuenta Supabase / Acceso a SendaMesh ---
function openAuthModal(redirectRoute = 'trails') {
  const user = supabase.getUser();
  const configured = supabase.isConfigured();

  openModal(
    `
    <div class="card-header">
      <h2 class="card-title">👤 Cuenta SendaMesh</h2>
      <button class="btn btn-xs btn-ghost" data-close-modal>✕</button>
    </div>

    ${
      !configured
        ? `<div class="hint-box">
            <strong>Entorno local (sin Supabase aún):</strong> como <code>config.js</code> todavía tiene credenciales de ejemplo, podés ingresar con un <strong>email y apodo local</strong> para desbloquear y probar todas las herramientas. Al cargar tus credenciales reales de Supabase, funcionará el login en la nube.
          </div>`
        : ''
    }

    ${
      user
        ? `
      <div class="card" style="background:var(--surface-alt)">
        <strong>Sesión iniciada</strong>
        <span class="mono small">${user.email}</span>
        <span class="muted small">Callsign: ${user.user_metadata?.callsign || 'Sin configurar'}</span>
      </div>
      <div class="action-row">
        <button id="btn-force-sync" class="btn btn-primary">🔄 Sincronizar ahora</button>
        <button id="btn-logout" class="btn btn-outline">Cerrar sesión</button>
      </div>
    `
        : `
      ${
        configured
          ? `
        <button type="button" id="btn-google-login" class="btn btn-outline btn-block" style="gap:8px">
          <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5c-.3 1.5-1.1 2.8-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.8z"/><path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-3l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.2 0-5.9-2.1-6.9-5H1.1v3.1C3.1 21.3 7.2 24 12 24z"/><path fill="#FBBC05" d="M5.1 14.2c-.2-.7-.4-1.4-.4-2.2s.1-1.5.4-2.2V6.7H1.1C.4 8.3 0 10.1 0 12s.4 3.7 1.1 5.3l4-3.1z"/><path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4C18 1.2 15.2 0 12 0 7.2 0 3.1 2.7 1.1 6.7l4 3.1c1-2.9 3.7-5 6.9-5z"/></svg>
          Continuar con Google
        </button>
        <div class="muted small" style="text-align:center">— o ingresá con email —</div>
      `
          : ''
      }
      <form id="auth-login-form" class="form-card" style="display:flex;flex-direction:column;gap:10px">
        <label class="field">
          <span>Email *</span>
          <input type="email" name="email" required placeholder="montanista@ejemplo.com" />
        </label>
        ${
          configured
            ? `
          <label class="field">
            <span>Contraseña (opcional si usás Magic Link)</span>
            <input type="password" name="password" placeholder="••••••••" />
          </label>
        `
            : ''
        }
        <label class="field">
          <span>Señal distintiva / Apodo (Callsign)</span>
          <input type="text" name="callsign" placeholder="Ej. LU4-Andes" />
        </label>
        <div class="action-row">
          ${
            configured
              ? `
            <button type="submit" name="action" value="login" class="btn btn-primary">Ingresar</button>
            <button type="submit" name="action" value="signup" class="btn btn-outline">Crear cuenta</button>
            <button type="submit" name="action" value="magic" class="btn btn-ghost">Magic Link</button>
          `
              : `<button type="submit" name="action" value="demo" class="btn btn-primary btn-block">Ingresar en modo local</button>`
          }
        </div>
      </form>
    `
    }
  `,
    (dlg) => {
      dlg.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', closeModal));

      dlg.querySelector('#btn-google-login')?.addEventListener('click', () => {
        try {
          supabase.signInWithGoogle();
        } catch (err) {
          notify(err.message, 'error');
        }
      });

      dlg.querySelector('#btn-logout')?.addEventListener('click', async () => {
        await supabase.signOut();
        notify('Sesión cerrada', 'info');
        closeModal();
        navigate('home');
      });

      dlg.querySelector('#btn-force-sync')?.addEventListener('click', async () => {
        const res = await syncEngine.syncAll({ force: true });
        notify(
          res.ok ? 'Sincronización con Supabase completada' : `No se pudo sincronizar (${res.reason})`,
          res.ok ? 'success' : 'warning'
        );
      });

      dlg.querySelector('#auth-login-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const action = e.submitter?.value || 'login';
        const fd = new FormData(e.target);
        const email = String(fd.get('email')).trim();
        const password = String(fd.get('password') || '');
        const callsign = String(fd.get('callsign') || '').trim();

        try {
          if (action === 'demo' || !configured) {
            await supabase.signInDemoLocal(email, callsign);
            notify('¡Bienvenido a SendaMesh!', 'success');
            closeModal();
            navigate(redirectRoute || 'trails');
          } else if (action === 'magic') {
            await supabase.signInWithMagicLink(email);
            notify('¡Te enviamos un Magic Link a tu correo!', 'success');
            closeModal();
          } else if (action === 'signup') {
            await supabase.signUp(email, password, { callsign });
            notify('Cuenta creada. Revisá tu email si requiere confirmación.', 'success');
            closeModal();
            if (supabase.getUser()) navigate(redirectRoute || 'trails');
          } else {
            await supabase.signInWithPassword(email, password);
            notify('¡Bienvenido a SendaMesh!', 'success');
            syncEngine.syncAll({ force: true });
            closeModal();
            navigate(redirectRoute || 'trails');
          }
        } catch (err) {
          notify(err.message, 'error');
        }
      });
    }
  );
}

// --- Badges de estado en Header ---
function updateGPSBadge() {
  const el = document.getElementById('gps-badge-label');
  if (!el) return;
  const st = gpsManager.getStatus();
  const labels = {
    watch_ble: st.bleConnected ? st.bleDeviceName.slice(0, 12) : 'Reloj BLE',
    manual: 'Manual',
    phone_eco: 'GPS Eco',
    phone_high: 'GPS Alta'
  };
  el.textContent = labels[st.mode] || 'GPS';
}

function updateAuthBadge() {
  const el = document.getElementById('auth-label');
  const user = supabase.getUser();
  if (el) {
    el.textContent = user ? user.user_metadata?.callsign || user.email.split('@')[0] : 'Ingresar';
  }
  // Bloquear/desbloquear visualmente las pestañas protegidas
  document.querySelectorAll('.nav-item[data-protected="true"]').forEach((btn) => {
    btn.classList.toggle('nav-locked', !user);
  });
}

function updateSyncBadge(detail) {
  const dot = document.getElementById('sync-dot');
  const label = document.getElementById('sync-label');
  if (!dot || !label) return;

  if (detail.isSyncing) {
    dot.textContent = '🔄';
    label.textContent = 'Sincronizando...';
  } else if (!detail.online) {
    dot.textContent = '🟠';
    label.textContent = detail.pending > 0 ? `Offline (${detail.pending})` : 'Offline';
  } else if (!detail.configured) {
    dot.textContent = '🟢';
    label.textContent = detail.pending > 0 ? `Local (${detail.pending})` : 'Online · Local';
  } else {
    dot.textContent = '🟢';
    label.textContent = detail.pending > 0 ? `Pendientes (${detail.pending})` : 'Sincronizado';
  }
}

// --- Tema Día / Refugio ---
function setupTheme() {
  const saved = localStorage.getItem('sendamesh_theme') || 'light';
  document.documentElement.dataset.theme = saved;
  const btn = document.getElementById('btn-theme-toggle');
  if (btn) btn.textContent = saved === 'dark' ? '☀️' : '🌙';

  btn?.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('sendamesh_theme', next);
    btn.textContent = next === 'dark' ? '☀️' : '🌙';
  });
}

function setupGPXFileHandler() {
  if (!('launchQueue' in window)) return;
  window.launchQueue.setConsumer(async (launchParams) => {
    if (!launchParams?.files?.length) return;
    let lastBounds = null;
    let importedCount = 0;

    for (const handle of launchParams.files) {
      try {
        const file = await handle.getFile();
        if (!file.name.toLowerCase().endsWith('.gpx')) continue;
        const text = await file.text();
        const parsed = parseGPX(text, file.name.replace(/\.gpx$/i, ''));
        await db.put(STORES.GPX_TRACKS, parsed);
        if (parsed.bounds) lastBounds = parsed.bounds;
        importedCount++;
      } catch (err) {
        notify(`Error abriendo GPX: ${err.message}`, 'error');
      }
    }

    if (importedCount > 0) {
      if (lastBounds) {
        setPendingMapFocus({
          lat: (lastBounds.north + lastBounds.south) / 2,
          lon: (lastBounds.east + lastBounds.west) / 2,
          zoom: 13
        });
      }
      notify(
        importedCount === 1
          ? '¡Archivo .GPX abierto e importado al Mapa Offline!'
          : `¡${importedCount} archivos .GPX importados al Mapa Offline!`,
        'success'
      );
      navigate('map');
    }
  });
}

// --- Arranque ---
async function boot() {
  setupTheme();
  setupPWAInstaller();
  const oauthLoggedIn = await supabase.handleOAuthCallback();
  await ensureSeedData();
  await syncEngine.init();
  registerServiceWorker();
  setupGPXFileHandler();
  if (oauthLoggedIn) {
    notify('¡Sesión iniciada con Google!', 'success');
  }

  // Navegación
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.route));
  });

  // Botones header
  document.getElementById('btn-gps-source')?.addEventListener('click', openGPSModal);
  document.getElementById('btn-auth-modal')?.addEventListener('click', () => openAuthModal(currentRoute === 'home' ? 'trails' : currentRoute));
  document.getElementById('btn-sync-status')?.addEventListener('click', async () => {
    if (!navigator.onLine) {
      notify('Sin conexión a internet. Tus cambios siguen seguros en IndexedDB.', 'warning');
      return;
    }
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      reg?.update().catch(() => {});
    }
    const res = await syncEngine.syncAll({ force: true });
    if (res.ok) {
      notify(`Actualizado con Supabase (${res.pullResult?.totalPulled || 0} registros revisados)`, 'success');
    } else if (res.reason === 'demo-mode') {
      notify('Modo Explorador Offline: configurá Supabase en config.js para sincronizar en la nube.', 'info');
    } else {
      notify('No se pudo conectar con Supabase. Reintentará automáticamente.', 'warning');
    }
  });

  // Cerrar modal al hacer clic en backdrop
  document.getElementById('modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') closeModal();
  });

  // Listeners globales
  window.addEventListener('sendamesh:sync-state', (e) => updateSyncBadge(e.detail));
  window.addEventListener('sendamesh:gps-updated', () => {
    updateGPSBadge();
    if (currentRoute === 'trails' || currentRoute === 'radio' || currentRoute === 'map') {
      navigate(currentRoute);
    }
  });
  window.addEventListener('sendamesh:mesh-updated', () => {
    if (currentRoute === 'radio' || currentRoute === 'map') navigate(currentRoute);
  });
  window.addEventListener('sendamesh:data-updated', () => navigate(currentRoute));
  window.addEventListener('sendamesh:auth-changed', updateAuthBadge);
  window.addEventListener('hashchange', () => {
    const hashRoute = window.location.hash.replace('#', '');
    if (ROUTES[hashRoute]) navigate(hashRoute);
  });

  updateGPSBadge();
  updateAuthBadge();

  const isLoggedIn = Boolean(supabase.getUser());
  const hashRoute = window.location.hash.replace('#', '');
  const initialRoute = isLoggedIn ? (ROUTES[hashRoute] ? hashRoute : 'trails') : 'home';
  await navigate(initialRoute);
}

boot().catch((err) => {
  console.error('Error al iniciar SendaMesh:', err);
  const view = document.getElementById('app-view');
  if (view) {
    view.innerHTML = `
      <div class="card" style="max-width:480px;margin:24px auto;text-align:center">
        <h2 class="card-title">⚠️ Error al iniciar SendaMesh</h2>
        <p class="muted small">${String(err?.message || err)}</p>
        <button class="btn btn-primary" onclick="location.reload()">Recargar aplicación</button>
      </div>
    `;
  }
});
