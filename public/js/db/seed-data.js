/**
 * Datos iniciales de referencia (Patagonia y Cuyo) para operar offline de inmediato.
 */

import { db, STORES } from './indexed-db.js';
import { isSupabaseConfigured } from '../config.js';

const now = Date.now();
const DAY = 24 * 60 * 60 * 1000;

export const SEED_REPEATERS = [
  {
    id: '11111111-1111-4111-8111-111111111101',
    name: 'Repetidora Loma del Pliegue (Emergencia)',
    zone: 'Zona Norte - El Chaltén',
    tx_freq: 150.395,
    rx_freq: 150.395,
    offset_mhz: 0.0,
    subtone_type: 'CTCSS',
    subtone_val: '123.0',
    location: { type: 'Point', coordinates: [-72.9218, -49.3602] },
    elevation_masl: 1480,
    organization: 'Parques Nacionales / Comisión de Auxilio',
    operational_status: 'ACTIVE',
    verified_at: new Date(now - 3 * DAY).toISOString()
  },
  {
    id: '11111111-1111-4111-8111-111111111102',
    name: 'Nodo Mesh Fitz Roy (LoRa 915 MHz)',
    zone: 'Zona Norte - El Chaltén',
    tx_freq: 915.0,
    rx_freq: 915.0,
    offset_mhz: 0.0,
    subtone_type: 'LORA',
    subtone_val: 'LongFast',
    location: { type: 'Point', coordinates: [-72.9520, -49.2880] },
    elevation_masl: 1120,
    organization: 'Red Comunitaria SendaMesh',
    operational_status: 'ACTIVE',
    verified_at: new Date(now - 1 * DAY).toISOString()
  },
  {
    id: '11111111-1111-4111-8111-111111111103',
    name: 'Repetidora Cerro Otto — CAB',
    zone: 'Nahuel Huapi - Bariloche',
    tx_freq: 146.94,
    rx_freq: 146.34,
    offset_mhz: -0.6,
    subtone_type: 'CTCSS',
    subtone_val: '100.0',
    location: { type: 'Point', coordinates: [-71.3712, -41.1455] },
    elevation_masl: 1405,
    organization: 'Club Andino Bariloche (CAX)',
    operational_status: 'ACTIVE',
    verified_at: new Date(now - 5 * DAY).toISOString()
  },
  {
    id: '11111111-1111-4111-8111-111111111104',
    name: 'Repetidora Cerro Catedral — Refugio Frey',
    zone: 'Nahuel Huapi - Bariloche',
    tx_freq: 147.24,
    rx_freq: 147.84,
    offset_mhz: 0.6,
    subtone_type: 'DCS',
    subtone_val: '023',
    location: { type: 'Point', coordinates: [-71.4875, -41.1965] },
    elevation_masl: 1980,
    organization: 'Club Andino Bariloche',
    operational_status: 'MAINTENANCE',
    verified_at: new Date(now - 10 * DAY).toISOString()
  },
  {
    id: '11111111-1111-4111-8111-111111111105',
    name: 'Frecuencia Patrulla de Rescate Vallecitos',
    zone: 'Cordón del Plata - Mendoza',
    tx_freq: 146.79,
    rx_freq: 146.19,
    offset_mhz: -0.6,
    subtone_type: 'CTCSS',
    subtone_val: '88.5',
    location: { type: 'Point', coordinates: [-69.3490, -32.9760] },
    elevation_masl: 3150,
    organization: 'Defensa Civil / Patrulla de Rescate',
    operational_status: 'ACTIVE',
    verified_at: new Date(now - 2 * DAY).toISOString()
  },
  {
    id: '11111111-1111-4111-8111-111111111106',
    name: 'Repetidora PN Lanín — Emergencias',
    zone: 'Parque Nacional Lanín - Neuquén',
    tx_freq: 150.395,
    rx_freq: 150.395,
    offset_mhz: 0.0,
    subtone_type: 'NONE',
    subtone_val: null,
    location: { type: 'Point', coordinates: [-71.3530, -40.1579] },
    elevation_masl: 1620,
    organization: 'Administración de Parques Nacionales (ICE Lanín)',
    operational_status: 'ACTIVE',
    verified_at: new Date(now - 2 * DAY).toISOString()
  },
  {
    id: '11111111-1111-4111-8111-111111111107',
    name: 'Repetidora Cerro Martial — CAU',
    zone: 'Ushuaia - Tierra del Fuego',
    tx_freq: 146.88,
    rx_freq: 146.28,
    offset_mhz: -0.6,
    subtone_type: 'CTCSS',
    subtone_val: '100.0',
    location: { type: 'Point', coordinates: [-68.3950, -54.7810] },
    elevation_masl: 1050,
    organization: 'Club Andino Ushuaia / Comisión de Auxilio',
    operational_status: 'ACTIVE',
    verified_at: new Date(now - 2 * DAY).toISOString()
  }
];

export const SEED_TRAIL_REPORTS = [
  {
    id: '22222222-2222-4222-8222-222222222201',
    trail_name: 'Senda Laguna de los Tres (Poincenot)',
    category: 'WATER_SOURCE',
    severity: 'INFO',
    description: 'Arroyo del Campamento Poincenot corriendo con excelente caudal y agua clara. Última recarga segura antes de la morrena.',
    location: { type: 'Point', coordinates: [-72.9712, -49.2761] },
    elevation_masl: 760,
    water_flow_rate: 'ABUNDANT',
    is_active: true,
    expires_at: new Date(now + 14 * DAY).toISOString(),
    created_at: new Date(now - 6 * 60 * 60 * 1000).toISOString(),
    _synced: true
  },
  {
    id: '22222222-2222-4222-8222-222222222202',
    trail_name: 'Filo Paso Superior — Loma del Pliegue',
    category: 'HAZARD',
    severity: 'CRITICAL',
    description: 'Planchón de hielo cristalizado en los últimos 300 m del filo. Indispensable grampones o microspikes y bastones.',
    location: { type: 'Point', coordinates: [-72.9311, -49.3542] },
    elevation_masl: 1420,
    water_flow_rate: null,
    is_active: true,
    expires_at: new Date(now + 5 * DAY).toISOString(),
    created_at: new Date(now - 18 * 60 * 60 * 1000).toISOString(),
    _synced: true
  },
  {
    id: '22222222-2222-4222-8222-222222222203',
    trail_name: 'Picada Refugio Frey (Cancha de Fútbol)',
    category: 'BLOCKED_TRAIL',
    severity: 'WARNING',
    description: 'Árbol caído bloqueando el puente chico del arroyo Van Titter. Se rodea fácil por la margen izquierda (+2 min).',
    location: { type: 'Point', coordinates: [-71.4610, -41.1852] },
    elevation_masl: 1380,
    water_flow_rate: null,
    is_active: true,
    expires_at: new Date(now + 10 * DAY).toISOString(),
    created_at: new Date(now - 2 * DAY).toISOString(),
    _synced: true
  },
  {
    id: '22222222-2222-4222-8222-222222222204',
    trail_name: 'Campamento Las Veguitas Inferior',
    category: 'CAMP_SITE',
    severity: 'INFO',
    description: 'Pircas en buen estado y reparadas del viento oeste. Vertiente a 80 m al sur con caudal bajo pero constante.',
    location: { type: 'Point', coordinates: [-69.3652, -32.9718] },
    elevation_masl: 3240,
    water_flow_rate: 'LOW',
    is_active: true,
    expires_at: new Date(now + 20 * DAY).toISOString(),
    created_at: new Date(now - 3 * DAY).toISOString(),
    _synced: true
  }
];

export const SEED_FEEDBACK = [
  {
    id: '33333333-3333-4333-8333-333333333301',
    type: 'FEATURE_REQUEST',
    title: 'Importar tracks GPX/KML offline y ver perfil de elevación',
    description: 'Poder cargar un archivo .gpx descargado antes de salir y ver el desnivel restante sin usar internet.',
    author_name: 'LU4-Martín',
    votes: 18,
    status: 'PLANNED',
    created_at: new Date(now - 4 * DAY).toISOString(),
    _synced: true
  },
  {
    id: '33333333-3333-4333-8333-333333333302',
    type: 'TRAIL_SUGGESTION',
    title: 'Sumar frecuencias de repetidoras de Sierra de la Ventana y Champaquí',
    description: 'Estaría buenísimo sumar los canales de Defensa Civil y bomberos voluntarios de Córdoba y Sierras Australes.',
    author_name: 'Sofi_Trek',
    votes: 12,
    status: 'OPEN',
    created_at: new Date(now - 2 * DAY).toISOString(),
    _synced: true
  },
  {
    id: '33333333-3333-4333-8333-333333333303',
    type: 'COMMENT',
    title: '¡Excelente el soporte para reloj BLE y nodos Meshtastic!',
    description: 'En travesías de 4 días cuidar la batería del celular hace toda la diferencia. ¡A seguir metiéndole!',
    author_name: 'Nico_Patagonia',
    votes: 9,
    status: 'SHIPPED',
    created_at: new Date(now - 1 * DAY).toISOString(),
    _synced: true
  }
];

export async function ensureSeedData() {
  // Las repetidoras VHF de referencia se conservan siempre como base offline
  const repCount = await db.count(STORES.RADIO_REPEATERS);
  if (repCount === 0) {
    await db.putMany(STORES.RADIO_REPEATERS, SEED_REPEATERS);
  }

  // En producción (con Supabase configurado): no cargar reportes ni feedback demo,
  // y limpiar los de prueba que hayan quedado cacheados previamente.
  if (isSupabaseConfigured()) {
    const purged = await db.getMeta('demo_purged_v2');
    if (!purged) {
      for (const t of SEED_TRAIL_REPORTS) await db.delete(STORES.TRAIL_REPORTS, t.id);
      for (const f of SEED_FEEDBACK) await db.delete(STORES.COMMUNITY_FEEDBACK, f.id);
      await db.setMeta('demo_purged_v2', true);
    }
    return;
  }

  const seeded = await db.getMeta('seeded_v1');
  if (seeded) return;

  const trailCount = await db.count(STORES.TRAIL_REPORTS);
  if (trailCount === 0) await db.putMany(STORES.TRAIL_REPORTS, SEED_TRAIL_REPORTS);

  const fbCount = await db.count(STORES.COMMUNITY_FEEDBACK);
  if (fbCount === 0) await db.putMany(STORES.COMMUNITY_FEEDBACK, SEED_FEEDBACK);

  await db.setMeta('seeded_v1', true);
}
