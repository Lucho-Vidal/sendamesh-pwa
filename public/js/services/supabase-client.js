/**
 * Cliente liviano de Supabase (Auth + REST PostgREST + RPC) sin bundler ni SDK pesado.
 */

import { APP_CONFIG, isSupabaseConfigured } from '../config.js';

const SESSION_KEY = 'sendamesh_supabase_session_v1';

class SupabaseClient {
  constructor() {
    this.session = this._loadSession();
  }

  _loadSession() {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed;
    } catch {
      return null;
    }
  }

  _saveSession(session) {
    this.session = session;
    try {
      if (session) {
        localStorage.setItem(SESSION_KEY, JSON.stringify(session));
      } else {
        localStorage.removeItem(SESSION_KEY);
      }
    } catch {
      // Ignorar
    }
    window.dispatchEvent(new CustomEvent('sendamesh:auth-changed', { detail: { user: this.getUser() } }));
  }

  isConfigured() {
    return isSupabaseConfigured();
  }

  getUser() {
    return this.session?.user || null;
  }

  getAccessToken() {
    return this.session?.access_token || null;
  }

  _headers({ preferReturn = false } = {}) {
    const token = this.getAccessToken() || APP_CONFIG.SUPABASE_ANON_KEY;
    const headers = {
      apikey: APP_CONFIG.SUPABASE_ANON_KEY,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    };
    if (preferReturn) {
      headers.Prefer = 'return=representation';
    }
    return headers;
  }

  /**
   * Ping rápido a Supabase para verificar conectividad real antes de sincronizar.
   */
  async ping() {
    if (!this.isConfigured() || !navigator.onLine) return false;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(`${APP_CONFIG.SUPABASE_URL}/rest/v1/`, {
        method: 'GET',
        headers: { apikey: APP_CONFIG.SUPABASE_ANON_KEY },
        signal: controller.signal
      });
      clearTimeout(timeout);
      return res.ok || res.status === 401 || res.status === 404;
    } catch {
      return false;
    }
  }

  // --- Auth ---

  async signUp(email, password, { fullName = 'Montañista', callsign = '' } = {}) {
    if (!this.isConfigured()) {
      throw new Error('Configurá SUPABASE_URL y SUPABASE_ANON_KEY en public/js/config.js para usar cuentas en la nube.');
    }
    const res = await fetch(`${APP_CONFIG.SUPABASE_URL}/auth/v1/signup`, {
      method: 'POST',
      headers: {
        apikey: APP_CONFIG.SUPABASE_ANON_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        email,
        password,
        data: { full_name: fullName, callsign }
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.msg || data.error_description || 'No se pudo registrar la cuenta');
    if (data.access_token) this._saveSession(data);
    return data;
  }

  async signInWithPassword(email, password) {
    if (!this.isConfigured()) {
      throw new Error('Supabase todavía no está configurado en public/js/config.js.');
    }
    const res = await fetch(`${APP_CONFIG.SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: {
        apikey: APP_CONFIG.SUPABASE_ANON_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ email, password })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error_description || data.msg || 'Credenciales inválidas');
    this._saveSession(data);
    return data;
  }

  async signInWithMagicLink(email) {
    if (!this.isConfigured()) {
      throw new Error('Supabase todavía no está configurado en public/js/config.js.');
    }
    const res = await fetch(`${APP_CONFIG.SUPABASE_URL}/auth/v1/otp`, {
      method: 'POST',
      headers: {
        apikey: APP_CONFIG.SUPABASE_ANON_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        email,
        create_user: true,
        options: { emailRedirectTo: window.location.origin }
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.msg || data.error_description || 'No se pudo enviar el enlace mágico');
    return data;
  }

  async signInDemoLocal(email, callsign = '') {
    const cleanEmail = String(email || '').trim();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      throw new Error('Ingresá un email válido para iniciar sesión.');
    }
    const demoSession = {
      access_token: 'local-demo-token',
      demo: true,
      user: {
        id: '00000000-0000-4000-8000-000000000001',
        email: cleanEmail,
        user_metadata: {
          full_name: cleanEmail.split('@')[0],
          callsign: callsign || cleanEmail.split('@')[0].toUpperCase().slice(0, 12)
        }
      }
    };
    this._saveSession(demoSession);
    return demoSession;
  }

  signInWithGoogle() {
    if (!this.isConfigured()) {
      throw new Error('Configurá SUPABASE_URL y SUPABASE_ANON_KEY en public/js/config.js para usar Google.');
    }
    const redirectTo = encodeURIComponent(window.location.origin);
    window.location.href = `${APP_CONFIG.SUPABASE_URL}/auth/v1/authorize?provider=google&redirect_to=${redirectTo}`;
  }

  /**
   * Captura el retorno OAuth (#access_token=...&refresh_token=...) desde Google / Magic Link
   * y guarda la sesión del usuario limpiando los tokens de la URL.
   */
  async handleOAuthCallback() {
    if (typeof window === 'undefined' || !this.isConfigured()) return false;
    const hash = window.location.hash || '';
    if (!hash.includes('access_token=')) return false;

    const params = new URLSearchParams(hash.replace(/^#/, ''));
    const accessToken = params.get('access_token');
    const refreshToken = params.get('refresh_token');
    if (!accessToken) return false;

    try {
      const res = await fetch(`${APP_CONFIG.SUPABASE_URL}/auth/v1/user`, {
        headers: {
          apikey: APP_CONFIG.SUPABASE_ANON_KEY,
          Authorization: `Bearer ${accessToken}`
        }
      });
      if (!res.ok) return false;
      const user = await res.json();
      this._saveSession({
        access_token: accessToken,
        refresh_token: refreshToken,
        user
      });
      window.history.replaceState(null, '', '#trails');
      return true;
    } catch {
      return false;
    }
  }

  async signOut() {
    if (this.isConfigured() && this.getAccessToken()) {
      try {
        await fetch(`${APP_CONFIG.SUPABASE_URL}/auth/v1/logout`, {
          method: 'POST',
          headers: this._headers()
        });
      } catch {
        // Ignorar si estamos offline
      }
    }
    this._saveSession(null);
  }

  // --- REST PostgREST ---

  async select(table, query = 'select=*') {
    if (!this.isConfigured()) return [];
    const res = await fetch(`${APP_CONFIG.SUPABASE_URL}/rest/v1/${table}?${query}`, {
      method: 'GET',
      headers: this._headers()
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`HTTP ${res.status}: ${errText}`);
    }
    return res.json();
  }

  async insert(table, payload) {
    const res = await fetch(`${APP_CONFIG.SUPABASE_URL}/rest/v1/${table}`, {
      method: 'POST',
      headers: this._headers({ preferReturn: true }),
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`HTTP ${res.status}: ${errText}`);
    }
    return res.json();
  }

  async update(table, id, payload) {
    const res = await fetch(`${APP_CONFIG.SUPABASE_URL}/rest/v1/${table}?id=eq.${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: this._headers({ preferReturn: true }),
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`HTTP ${res.status}: ${errText}`);
    }
    return res.json();
  }

  async rpc(fnName, params = {}) {
    const res = await fetch(`${APP_CONFIG.SUPABASE_URL}/rest/v1/rpc/${fnName}`, {
      method: 'POST',
      headers: this._headers(),
      body: JSON.stringify(params)
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`HTTP ${res.status}: ${errText}`);
    }
    return res.json();
  }
}

export const supabase = new SupabaseClient();
