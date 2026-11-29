/**
 * Motor de Sincronización Bidireccional Offline-First (FIFO + Backoff Exponencial).
 *
 * 1. PUSH: Encola escrituras en IndexedDB ("sync_queue") y las envía a Supabase REST API
 *    en orden FIFO cuando detecta conexión + ping exitoso.
 * 2. PULL: Cuando hay internet y Supabase está configurado, descarga actualizaciones
 *    recientes de repetidoras, novedades activas, feedback y planes propios.
 */

import { db, STORES } from './indexed-db.js';
import { supabase } from '../services/supabase-client.js';
import { generateUUID } from '../utils/geo.js';
import { APP_CONFIG } from '../config.js';

const MAX_BACKOFF_MS = 5 * 60 * 1000; // 5 minutos
const BASE_BACKOFF_MS = 1000;

export function computeBackoffMs(retries) {
  const safeRetries = Math.max(0, Number(retries) || 0);
  return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** safeRetries);
}

class SyncEngine {
  constructor() {
    this.isSyncing = false;
    this.lastSyncAt = null;
    this.lastPullCount = 0;
    this.timer = null;
  }

  async init() {
    this.lastSyncAt = await db.getMeta('last_sync_at');

    window.addEventListener('online', () => {
      this._emitState();
      this.syncAll({ reason: 'online-event' });
    });

    window.addEventListener('offline', () => {
      this._emitState();
    });

    // Chequeo periódico cuando hay internet
    this.timer = setInterval(() => {
      if (navigator.onLine) {
        this.syncAll({ reason: 'periodic' });
      }
    }, APP_CONFIG.AUTO_SYNC_INTERVAL_MS);

    this._emitState();

    // Sincronización inicial al abrir si hay señal
    if (navigator.onLine) {
      this.syncAll({ reason: 'startup' });
    }
  }

  async getPendingCount() {
    return db.count(STORES.SYNC_QUEUE);
  }

  async _emitState(extra = {}) {
    const pending = await this.getPendingCount();
    window.dispatchEvent(
      new CustomEvent('sendamesh:sync-state', {
        detail: {
          online: navigator.onLine,
          configured: supabase.isConfigured(),
          isSyncing: this.isSyncing,
          pending,
          lastSyncAt: this.lastSyncAt,
          ...extra
        }
      })
    );
  }

  /**
   * Encola una operación (INSERT / UPDATE / RPC) en sync_queue con esquema FIFO estándar.
   */
  async enqueue(table, operation, payload) {
    const queueItem = {
      id: generateUUID(),
      table,
      operation, // 'INSERT' | 'UPDATE' | 'RPC'
      payload,
      created_at: Date.now(),
      status: 'PENDING',
      retries: 0,
      next_retry_at: 0
    };

    await db.put(STORES.SYNC_QUEUE, queueItem);
    await this._emitState();

    // Intento inmediato si hay conexión y Supabase configurado
    if (navigator.onLine && supabase.isConfigured()) {
      this.processQueue();
    }

    return queueItem;
  }

  /**
   * Ejecuta Push (cola FIFO) + Pull (descarga de novedades de Supabase).
   */
  async syncAll({ force = false, reason = 'manual' } = {}) {
    if (this.isSyncing) return { ok: false, reason: 'already-syncing' };
    if (!navigator.onLine) {
      await this._emitState();
      return { ok: false, reason: 'offline' };
    }
    if (!supabase.isConfigured()) {
      await this._emitState();
      return { ok: false, reason: 'demo-mode' };
    }

    this.isSyncing = true;
    await this._emitState();

    try {
      const reachable = await supabase.ping();
      if (!reachable) {
        this.isSyncing = false;
        await this._emitState();
        return { ok: false, reason: 'unreachable' };
      }

      const pushResult = await this.processQueue({ force });
      const pullResult = await this.pullUpdates();

      this.lastSyncAt = Date.now();
      await db.setMeta('last_sync_at', this.lastSyncAt);

      this.isSyncing = false;
      await this._emitState({ reason, pushResult, pullResult });

      window.dispatchEvent(new CustomEvent('sendamesh:data-updated', { detail: { pushResult, pullResult } }));
      return { ok: true, pushResult, pullResult };
    } catch (err) {
      this.isSyncing = false;
      await this._emitState({ error: err.message });
      return { ok: false, error: err.message };
    }
  }

  /**
   * Procesa tareas de sync_queue en orden FIFO estricto con backoff exponencial.
   */
  async processQueue({ force = false } = {}) {
    const items = await db.getAll(STORES.SYNC_QUEUE);
    items.sort((a, b) => a.created_at - b.created_at);

    let synced = 0;
    let failed = 0;
    const now = Date.now();

    for (const item of items) {
      if (!force && item.next_retry_at && item.next_retry_at > now) {
        continue;
      }

      try {
        if (item.operation === 'INSERT') {
          await supabase.insert(item.table, item.payload);
        } else if (item.operation === 'UPDATE') {
          await supabase.update(item.table, item.payload.id, item.payload);
        } else if (item.operation === 'RPC') {
          await supabase.rpc(item.table, item.payload);
        }

        // Confirmación 200/201 -> remover de la cola y marcar local como sincronizado
        await db.delete(STORES.SYNC_QUEUE, item.id);
        await this._markLocalSynced(item.table, item.payload?.id);
        synced++;
      } catch (err) {
        failed++;
        const nextRetries = (item.retries || 0) + 1;
        const backoff = computeBackoffMs(nextRetries);
        await db.put(STORES.SYNC_QUEUE, {
          ...item,
          status: 'RETRY_WAIT',
          retries: nextRetries,
          last_error: err.message,
          next_retry_at: Date.now() + backoff
        });
      }
    }

    await this._emitState();
    return { synced, failed };
  }

  async _markLocalSynced(table, recordId) {
    if (!recordId) return;
    const storeMap = {
      trail_reports: STORES.TRAIL_REPORTS,
      radio_repeaters: STORES.RADIO_REPEATERS,
      expedition_plans: STORES.EXPEDITION_PLANS,
      community_feedback: STORES.COMMUNITY_FEEDBACK
    };
    const store = storeMap[table];
    if (!store) return;
    const local = await db.get(store, recordId);
    if (local) {
      await db.put(store, { ...local, _synced: true });
    }
  }

  /**
   * Descarga actualizaciones recientes desde Supabase y las fusiona en IndexedDB.
   */
  async pullUpdates() {
    let totalPulled = 0;

    try {
      const repeaters = await supabase.select('radio_repeaters', 'select=*&order=name.asc');
      if (Array.isArray(repeaters) && repeaters.length > 0) {
        await db.putMany(
          STORES.RADIO_REPEATERS,
          repeaters.map((r) => ({ ...r, _synced: true }))
        );
        totalPulled += repeaters.length;
      }
    } catch {
      // Continuar con otras tablas
    }

    try {
      const nowIso = new Date().toISOString();
      const reports = await supabase.select(
        'trail_reports',
        `select=*&is_active=eq.true&expires_at=gt.${encodeURIComponent(nowIso)}&order=created_at.desc&limit=100`
      );
      if (Array.isArray(reports) && reports.length > 0) {
        await db.putMany(
          STORES.TRAIL_REPORTS,
          reports.map((r) => ({ ...r, _synced: true }))
        );
        totalPulled += reports.length;
      }
    } catch {
      // Continuar
    }

    try {
      const feedback = await supabase.select(
        'community_feedback',
        'select=*&order=votes.desc,created_at.desc&limit=100'
      );
      if (Array.isArray(feedback) && feedback.length > 0) {
        await db.putMany(
          STORES.COMMUNITY_FEEDBACK,
          feedback.map((f) => ({ ...f, _synced: true }))
        );
        totalPulled += feedback.length;
      }
    } catch {
      // Continuar
    }

    if (supabase.getUser()) {
      try {
        const plans = await supabase.select('expedition_plans', 'select=*&order=created_at.desc&limit=30');
        if (Array.isArray(plans) && plans.length > 0) {
          await db.putMany(
            STORES.EXPEDITION_PLANS,
            plans.map((p) => ({ ...p, _synced: true }))
          );
          totalPulled += plans.length;
        }
      } catch {
        // Continuar
      }
    }

    this.lastPullCount = totalPulled;
    return { totalPulled };
  }
}

export const syncEngine = new SyncEngine();
