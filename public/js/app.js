/**
 * SendaMesh — Controlador Principal (Router, Instalador PWA, Auto-Update SW,
 * Selector de GPS Reloj BLE / Celular y Autenticación Supabase).
 */

import { ensureSeedData } from './db/seed-data.js';
import { syncEngine } from './db/sync-engine.js';
import { supabase } from './services/supabase-client.js';
import { gpsManager } from './services/gps-manager.js';
import { formatCoords } from './utils/geo.js';
import { renderTrailReports } from './modules/trail-reports.js';
import { renderOfflineMap } from './modules/offline-map.js';
import { renderRadioDirectory } from './modules/radio-directory.js';
import { renderDispatch } from './modules/dispatch.js';
import { renderLogistics } from './modules/logistics.js';
import { renderCommunity } from './modules/community.js';

const ROUTES = {
  trails: renderTrailReports,
  map: renderOfflineMap,
  radio: renderRadioDirectory,
  dispatch: renderDispatch,
  logistics: renderLogistics,
  community: renderCommunity
};

let currentRoute = 'trails';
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

// --- Router ---
async function navigate(route) {
  currentRoute = ROUTES[route] ? route : 'trails';
  if (window.location.hash !== `#${currentRoute}`) {
    window.history.replaceState(null, '', `#${currentRoute}`);
  }

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.route === currentRoute);
  });

  const view = document.getElementById('app-view');
  await ROUTES[currentRoute](view, { notify });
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

// --- Modal de Cuenta Supabase / Modo Explorador Offline ---
function openAuthModal() {
  const user = supabase.getUser();
  const configured = supabase.isConfigured();

  openModal(
    `
    <div class="card-header">
      <h2 class="card-title">👤 Cuenta y Sincronización Supabase</h2>
      <button class="btn btn-xs btn-ghost" data-close-modal>✕</button>
    </div>

    ${
      !configured
        ? `<div class="hint-box">
            <strong>Modo Explorador Offline activo:</strong> todavía no configuraste <code>SUPABASE_URL</code> y <code>SUPABASE_ANON_KEY</code> en <code>public/js/config.js</code>. Podés usar toda la app offline; cuando cargues tus credenciales, tus datos encolados se sincronizarán automáticamente.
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
      <form id="auth-login-form" class="form-card" style="display:flex;flex-direction:column;gap:10px">
        <label class="field">
          <span>Email</span>
          <input type="email" name="email" required placeholder="montanista@ejemplo.com" />
        </label>
        <label class="field">
          <span>Contraseña (opcional si usás Magic Link)</span>
          <input type="password" name="password" placeholder="••••••••" />
        </label>
        <label class="field">
          <span>Señal distintiva / Apodo (para registro nuevo)</span>
          <input type="text" name="callsign" placeholder="Ej. LU4-Andes" />
        </label>
        <div class="action-row">
          <button type="submit" name="action" value="login" class="btn btn-primary">Ingresar</button>
          <button type="submit" name="action" value="signup" class="btn btn-outline">Crear cuenta</button>
          <button type="submit" name="action" value="magic" class="btn btn-ghost">Enviar Magic Link</button>
        </div>
      </form>
      <p class="muted small">También podés seguir usando SendaMesh como <strong>Invitado Offline</strong> sin iniciar sesión.</p>
    `
    }
  `,
    (dlg) => {
      dlg.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', closeModal));

      dlg.querySelector('#btn-logout')?.addEventListener('click', async () => {
        await supabase.signOut();
        notify('Sesión cerrada (modo offline local activo)', 'info');
        closeModal();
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
          if (action === 'magic') {
            await supabase.signInWithMagicLink(email);
            notify('¡Te enviamos un Magic Link a tu correo!', 'success');
            closeModal();
          } else if (action === 'signup') {
            await supabase.signUp(email, password, { callsign });
            notify('Cuenta creada. Revisá tu email si requiere confirmación.', 'success');
            closeModal();
          } else {
            await supabase.signInWithPassword(email, password);
            notify('¡Bienvenido a SendaMesh!', 'success');
            syncEngine.syncAll({ force: true });
            closeModal();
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
  if (!el) return;
  const user = supabase.getUser();
  el.textContent = user ? user.user_metadata?.callsign || user.email.split('@')[0] : 'Invitado';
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

// --- Arranque ---
async function boot() {
  setupTheme();
  setupPWAInstaller();
  await ensureSeedData();
  await syncEngine.init();
  registerServiceWorker();

  // Navegación
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.route));
  });

  // Botones header
  document.getElementById('btn-gps-source')?.addEventListener('click', openGPSModal);
  document.getElementById('btn-auth-modal')?.addEventListener('click', openAuthModal);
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
    if (currentRoute === 'radio') navigate(currentRoute);
  });
  window.addEventListener('sendamesh:data-updated', () => navigate(currentRoute));
  window.addEventListener('sendamesh:auth-changed', updateAuthBadge);
  window.addEventListener('hashchange', () => {
    const hashRoute = window.location.hash.replace('#', '');
    if (ROUTES[hashRoute]) navigate(hashRoute);
  });

  updateGPSBadge();
  updateAuthBadge();

  const initialRoute = window.location.hash.replace('#', '') || 'trails';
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
