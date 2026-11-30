import test from 'node:test';
import assert from 'node:assert/strict';

// Mock mínimo de window/localStorage para importar módulos que usan almacenamiento de navegador
globalThis.localStorage = {
  _map: new Map(),
  getItem(k) { return this._map.get(k) ?? null; },
  setItem(k, v) { this._map.set(k, String(v)); },
  removeItem(k) { this._map.delete(k); }
};
globalThis.window = {
  addEventListener() {},
  dispatchEvent() {}
};
globalThis.CustomEvent = class CustomEvent {
  constructor(type, opts) { this.type = type; this.detail = opts?.detail; }
};

import {
  haversineKm,
  calculateBearing,
  bearingToCardinal,
  extractLatLon,
  toEWKTPoint
} from '../public/js/utils/geo.js';
import { generateQRMatrix, generateQRSvg } from '../public/js/utils/qr-generator.js';
import { calculateHikingTime, calculateFuelNeeds } from '../public/js/modules/logistics.js';
import { buildMeshPacket, parseMeshPacket } from '../public/js/services/ble-mesh.js';
import { gpsManager } from '../public/js/services/gps-manager.js';
import { computeBackoffMs } from '../public/js/db/sync-engine.js';

test('geo.js: distancia Haversine y rumbo entre El Chaltén y Poincenot', () => {
  const km = haversineKm(-49.3314, -72.8863, -49.2761, -72.9712);
  assert.ok(km > 7.5 && km < 9.5, `Esperado ~8.7 km, obtenido ${km}`);

  const bearing = calculateBearing(-49.3314, -72.8863, -49.2761, -72.9712);
  assert.equal(bearingToCardinal(bearing), 'NO');

  const fromGeoJson = extractLatLon({ type: 'Point', coordinates: [-72.8863, -49.3314] });
  assert.deepEqual(fromGeoJson, { lat: -49.3314, lon: -72.8863 });

  const ewkt = toEWKTPoint(-49.3314, -72.8863);
  assert.equal(ewkt, 'SRID=4326;POINT(-72.8863 -49.3314)');
  assert.deepEqual(extractLatLon(ewkt), { lat: -49.3314, lon: -72.8863 });
});

test('logistics.js: cálculo de marcha Munter y combustible de gas', () => {
  const hike = calculateHikingTime({
    distanceKm: 12,
    ascentM: 800,
    descentM: 800,
    packWeightKg: 12,
    pace: 'moderate'
  });
  assert.ok(hike.totalHours > 4.5 && hike.totalHours < 6.5, `Horas inesperadas: ${hike.totalHours}`);
  assert.ok(hike.waterLitersRecommended >= 2.5);

  const normalFuel = calculateFuelNeeds({ people: 2, days: 3, meltSnow: false, altitudeMasl: 1200 });
  const snowFuel = calculateFuelNeeds({ people: 2, days: 3, meltSnow: true, altitudeMasl: 3200 });
  assert.ok(snowFuel.totalGrams > normalFuel.totalGrams * 2);
  assert.ok(snowFuel.canisters230g >= 2);
});

test('qr-generator.js: genera matriz QR válida y SVG offline', () => {
  const payload = 'SENDAMESH-PLAN|EXP:FitzRoy|PAX:2|VHF:150.395|DEAD:2026-11-29T20:00Z';
  const qr = generateQRMatrix(payload);
  assert.ok(qr.size >= 21 && (qr.size - 17) % 4 === 0);
  assert.equal(qr.matrix.length, qr.size);
  // Esquina superior izquierda del finder pattern siempre oscura
  assert.equal(qr.matrix[0][0], 1);

  const svg = generateQRSvg(payload);
  assert.ok(svg.startsWith('<svg') && svg.includes('<path d='));
});

test('ble-mesh.js: paquete compacto LoRa respeta límite de 200 bytes y es reversible', () => {
  const longText = 'A'.repeat(300);
  const pkt = buildMeshPacket({
    type: 'WTR',
    callsign: 'LU4-TEST',
    lat: -49.2761,
    lon: -72.9712,
    elevation: 760,
    message: longText
  });
  assert.ok(pkt.bytes <= 200, `Excedió 200 bytes: ${pkt.bytes}`);

  const parsed = parseMeshPacket(pkt.payload);
  assert.equal(parsed.type, 'WTR');
  assert.equal(parsed.callsign, 'LU4-TEST');
  assert.equal(parsed.lat, -49.2761);
  assert.equal(parsed.lon, -72.9712);
  assert.equal(parsed.elevation, 760);
});

test('gps-manager.js: decodifica BLE Location & Speed (UUID 0x2A67) de un reloj', () => {
  // Flags: bit2 (Location=0x04) + bit3 (Elevation=0x08) = 0x000C
  const buf = new ArrayBuffer(2 + 8 + 3);
  const dv = new DataView(buf);
  dv.setUint16(0, 0x000c, true);
  dv.setInt32(2, Math.round(-49.3314 * 1e7), true);
  dv.setInt32(6, Math.round(-72.8863 * 1e7), true);
  // Elevación 1420.00 m -> 142000 en 24-bit little endian
  const elev = 142000;
  dv.setUint8(10, elev & 0xff);
  dv.setUint8(11, (elev >> 8) & 0xff);
  dv.setUint8(12, (elev >> 16) & 0xff);

  const parsed = gpsManager.parseBLELocationAndSpeed(dv);
  assert.ok(Math.abs(parsed.lat - -49.3314) < 0.0001);
  assert.ok(Math.abs(parsed.lon - -72.8863) < 0.0001);
  assert.equal(parsed.elevation, 1420);
});

test('sync-engine.js: backoff exponencial con tope de 5 minutos', () => {
  assert.equal(computeBackoffMs(0), 1000);
  assert.equal(computeBackoffMs(1), 2000);
  assert.equal(computeBackoffMs(2), 4000);
  assert.equal(computeBackoffMs(10), 5 * 60 * 1000);
});

import {
  latLonToTile,
  getTilesInBounds,
  estimateDownloadSizeKB
} from '../public/js/services/offline-tiles.js';
import { parseGPX } from '../public/js/utils/gpx-parser.js';

test('offline-tiles.js: conversión Slippy Map y cálculo de tiles en El Chaltén', () => {
  const t = latLonToTile(-49.3314, -72.8863, 12);
  assert.equal(t.z, 12);
  assert.ok(t.x > 0 && t.x < 4096);
  assert.ok(t.y > 0 && t.y < 4096);

  const bounds = { north: -49.25, south: -49.38, east: -72.84, west: -73.02 };
  const tiles = getTilesInBounds(bounds, 11, 13);
  assert.ok(tiles.length > 5 && tiles.length < 100, `Tiles inesperados: ${tiles.length}`);
  assert.ok(estimateDownloadSizeKB(tiles.length) > 0);
});

test('gpx-parser.js: parsea tracks, waypoints, distancia y desnivel acumulado', () => {
  const sampleGpx = `<?xml version="1.0" encoding="UTF-8"?>
  <gpx version="1.1">
    <wpt lat="-49.3314" lon="-72.8863"><name>Inicio Chaltén</name><ele>410</ele></wpt>
    <trk>
      <name>Senda Fitz Roy Demo</name>
      <trkseg>
        <trkpt lat="-49.3314" lon="-72.8863"><ele>410</ele></trkpt>
        <trkpt lat="-49.3100" lon="-72.9200"><ele>680</ele></trkpt>
        <trkpt lat="-49.2761" lon="-72.9712"><ele>760</ele></trkpt>
      </trkseg>
    </trk>
  </gpx>`;

  const parsed = parseGPX(sampleGpx);
  assert.equal(parsed.name, 'Senda Fitz Roy Demo');
  assert.equal(parsed.points.length, 3);
  assert.equal(parsed.waypoints.length, 1);
  assert.ok(parsed.distanceKm > 7.5 && parsed.distanceKm < 9.5);
  assert.equal(parsed.ascentM, 350);
  assert.equal(parsed.descentM, 0);
  assert.equal(parsed.minEle, 410);
  assert.equal(parsed.maxEle, 760);
});

import { boundsFromCenterRadiusKm, MAX_TILES_PER_BATCH } from '../public/js/services/offline-tiles.js';
import { summarizeChecklist, DEFAULT_PACK_ITEMS } from '../public/js/modules/logistics.js';

test('offline-tiles.js: boundsFromCenterRadiusKm soporta 10 km y 25 km dentro del límite', () => {
  const b10 = boundsFromCenterRadiusKm(-49.3314, -72.8863, 10);
  assert.ok(b10.north > -49.3314 && b10.south < -49.3314);
  assert.ok(b10.east > -72.8863 && b10.west < -72.8863);
  const tiles10 = getTilesInBounds(b10, 11, 14);
  assert.ok(tiles10.length > 10 && tiles10.length <= MAX_TILES_PER_BATCH);

  const b25 = boundsFromCenterRadiusKm(-49.3314, -72.8863, 25);
  const tiles25Reg = getTilesInBounds(b25, 10, 13);
  const tiles25Trav = getTilesInBounds(b25, 11, 14);
  assert.ok(tiles25Reg.length <= MAX_TILES_PER_BATCH, `25km z10-13 excedió límite: ${tiles25Reg.length}`);
  assert.ok(tiles25Trav.length <= MAX_TILES_PER_BATCH, `25km z11-14 excedió límite: ${tiles25Trav.length}`);
});

test('logistics.js: summarizeChecklist calcula progreso y peso total en kg', () => {
  const sample = DEFAULT_PACK_ITEMS.map((item, idx) => ({ ...item, checked: idx < 3 }));
  const summary = summarizeChecklist(sample);
  assert.equal(summary.total, DEFAULT_PACK_ITEMS.length);
  assert.equal(summary.checkedCount, 3);
  assert.equal(summary.checkedGrams, 2200 + 1200 + 480);
  assert.equal(summary.checkedKg, 3.88);
  assert.equal(summary.byCategory.sleep.checked, 3);
});

import { computeTrackNavigation } from '../public/js/services/trail-navigator.js';
import { getTilesAlongTrack } from '../public/js/services/offline-tiles.js';

test('trail-navigator.js: calcula navegación en senda, progreso, próximo waypoint y alerta fuera de senda', () => {
  const track = {
    name: 'Senda Test',
    distanceKm: 8.7,
    points: [
      [-49.3314, -72.8863, 410],
      [-49.3100, -72.9200, 680],
      [-49.2761, -72.9712, 760]
    ],
    waypoints: [
      { lat: -49.2761, lon: -72.9712, name: 'Campamento Poincenot' }
    ]
  };

  // Sobre el sendero (inicio)
  const onTrail = computeTrackNavigation({ lat: -49.3314, lon: -72.8863 }, track);
  assert.equal(onTrail.isOffTrail, false);
  assert.equal(onTrail.offTrailMeters, 0);
  assert.equal(onTrail.remainingAscentM, 350);
  assert.equal(onTrail.nextWaypoint.name, 'Campamento Poincenot');

  // Desviado ~200m al Este (> 45m -> dispara alerta)
  const offTrail = computeTrackNavigation({ lat: -49.3314, lon: -72.8830 }, track);
  assert.equal(offTrail.isOffTrail, true);
  assert.ok(offTrail.offTrailMeters > 150);
  assert.equal(offTrail.targetCardinal, 'O');
});

test('gpx-parser.js: extrae imágenes de Wikiloc (<link> y <desc><img>) y símbolo de waypoint', () => {
  const wikilocGpx = `<?xml version="1.0" encoding="UTF-8"?>
  <gpx version="1.1">
    <wpt lat="-49.2761" lon="-72.9712">
      <name>Vertiente Poincenot</name>
      <ele>760</ele>
      <sym>Water</sym>
      <desc><![CDATA[Agua limpia <img src="https://s1.wklcdn.com/image_1.jpg" />]]></desc>
      <link href="https://s1.wklcdn.com/image_2.jpg"><type>image/jpeg</type></link>
      <link href="https://es.wikiloc.com/rutas-senderismo/ejemplo-123" />
    </wpt>
    <trk><name>Ruta Wikiloc</name><trkseg><trkpt lat="-49.3314" lon="-72.8863"><ele>410</ele></trkpt></trkseg></trk>
  </gpx>`;

  const parsed = parseGPX(wikilocGpx);
  assert.equal(parsed.waypoints.length, 1);
  assert.equal(parsed.waypoints[0].sym, 'Water');
  assert.ok(parsed.waypoints[0].desc.includes('Agua limpia'));
  assert.deepEqual(parsed.waypoints[0].images, [
    'https://s1.wklcdn.com/image_1.jpg',
    'https://s1.wklcdn.com/image_2.jpg'
  ]);
  assert.deepEqual(parsed.waypoints[0].links, ['https://es.wikiloc.com/rutas-senderismo/ejemplo-123']);
});

test('offline-tiles.js: límite 4000 tiles y corredor a lo largo del track usa menos tiles que cuadrado', () => {
  assert.equal(MAX_TILES_PER_BATCH, 4000);
  const pts = [
    [-49.3314, -72.8863, 410],
    [-49.3100, -72.9200, 680],
    [-49.2761, -72.9712, 760]
  ];
  const corridorTiles = getTilesAlongTrack(pts, 1.5, 11, 14);
  assert.ok(corridorTiles.length > 5 && corridorTiles.length < 300, `Corredor inesperado: ${corridorTiles.length}`);
});

import { computeParentTileCrop, TILE_PROVIDERS } from '../public/js/services/offline-tiles.js';

test('offline-tiles.js: proveedores Esri HD (z18) y cálculo de recorte de tile padre para overzoom z19', () => {
  assert.equal(TILE_PROVIDERS.esri_imagery.maxNativeZoom, 18);
  assert.equal(TILE_PROVIDERS.esri_topo.maxNativeZoom, 18);
  assert.equal(TILE_PROVIDERS.opentopomap.maxZoom, 19);

  // Tile (z16, x=101, y=203) escalado desde padre z14 (dz=2 => scale=4, cuadrante 64x64)
  const crop = computeParentTileCrop(16, 101, 203, 14);
  assert.equal(crop.parentZ, 14);
  assert.equal(crop.parentX, 25);
  assert.equal(crop.parentY, 50);
  assert.equal(crop.sw, 64);
  assert.equal(crop.sh, 64);
  assert.equal(crop.sx, 64); // 101 - 25*4 = 1 => 1 * 64
  assert.equal(crop.sy, 192); // 203 - 50*4 = 3 => 3 * 64
});
