/**
 * Driver nativo de IndexedDB para persistencia 100% offline.
 */

const DB_NAME = 'sendamesh_db';
const DB_VERSION = 3;

export const STORES = {
  TRAIL_REPORTS: 'trail_reports',
  RADIO_REPEATERS: 'radio_repeaters',
  EXPEDITION_PLANS: 'expedition_plans',
  COMMUNITY_FEEDBACK: 'community_feedback',
  SYNC_QUEUE: 'sync_queue',
  APP_META: 'app_meta',
  GPX_TRACKS: 'gpx_tracks',
  OFFLINE_ZONES: 'offline_zones',
  MAP_TILES: 'map_tiles'
};

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = event.target.result;

      if (!db.objectStoreNames.contains(STORES.TRAIL_REPORTS)) {
        const s = db.createObjectStore(STORES.TRAIL_REPORTS, { keyPath: 'id' });
        s.createIndex('created_at', 'created_at', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.RADIO_REPEATERS)) {
        const s = db.createObjectStore(STORES.RADIO_REPEATERS, { keyPath: 'id' });
        s.createIndex('zone', 'zone', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.EXPEDITION_PLANS)) {
        const s = db.createObjectStore(STORES.EXPEDITION_PLANS, { keyPath: 'id' });
        s.createIndex('created_at', 'created_at', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.COMMUNITY_FEEDBACK)) {
        const s = db.createObjectStore(STORES.COMMUNITY_FEEDBACK, { keyPath: 'id' });
        s.createIndex('created_at', 'created_at', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.SYNC_QUEUE)) {
        const s = db.createObjectStore(STORES.SYNC_QUEUE, { keyPath: 'id' });
        s.createIndex('created_at', 'created_at', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.APP_META)) {
        db.createObjectStore(STORES.APP_META, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORES.GPX_TRACKS)) {
        const s = db.createObjectStore(STORES.GPX_TRACKS, { keyPath: 'id' });
        s.createIndex('created_at', 'created_at', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.OFFLINE_ZONES)) {
        const s = db.createObjectStore(STORES.OFFLINE_ZONES, { keyPath: 'id' });
        s.createIndex('created_at', 'created_at', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.MAP_TILES)) {
        db.createObjectStore(STORES.MAP_TILES, { keyPath: 'url' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

async function runTx(storeName, mode, operation) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const req = operation(store);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export const db = {
  async getAll(storeName) {
    return runTx(storeName, 'readonly', (store) => store.getAll());
  },

  async get(storeName, key) {
    return runTx(storeName, 'readonly', (store) => store.get(key));
  },

  async put(storeName, value) {
    return runTx(storeName, 'readwrite', (store) => store.put(value));
  },

  async putMany(storeName, values) {
    if (!Array.isArray(values) || values.length === 0) return;
    const database = await openDB();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      for (const item of values) {
        store.put(item);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async delete(storeName, key) {
    return runTx(storeName, 'readwrite', (store) => store.delete(key));
  },

  async clear(storeName) {
    return runTx(storeName, 'readwrite', (store) => store.clear());
  },

  async count(storeName) {
    return runTx(storeName, 'readonly', (store) => store.count());
  },

  async getMeta(key) {
    const row = await this.get(STORES.APP_META, key);
    return row ? row.value : null;
  },

  async setMeta(key, value) {
    return this.put(STORES.APP_META, { key, value, updated_at: Date.now() });
  }
};
