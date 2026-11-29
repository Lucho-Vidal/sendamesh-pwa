/**
 * Parser 100% offline de archivos .GPX (tracks y waypoints) sin dependencias externas.
 * Calcula distancia total (Haversine), desnivel positivo/negativo acumulado y bounding box.
 */

import { haversineKm, generateUUID } from './geo.js';

/**
 * Parsea el contenido XML de un archivo .gpx y devuelve un objeto listo para IndexedDB y Leaflet.
 */
export function parseGPX(xmlText, fallbackName = 'Track importado') {
  if (!xmlText || typeof xmlText !== 'string') {
    throw new Error('El archivo GPX está vacío.');
  }

  let name = fallbackName;
  const points = [];
  const waypoints = [];

  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    const nameEl = doc.querySelector('trk > name') || doc.querySelector('metadata > name');
    if (nameEl?.textContent?.trim()) name = nameEl.textContent.trim();

    doc.querySelectorAll('trkpt, rtept').forEach((pt) => {
      const lat = Number(pt.getAttribute('lat'));
      const lon = Number(pt.getAttribute('lon'));
      const eleEl = pt.querySelector('ele');
      const ele = eleEl ? Number(eleEl.textContent) : null;
      if (!Number.isNaN(lat) && !Number.isNaN(lon)) {
        points.push([lat, lon, Number.isNaN(ele) ? null : ele]);
      }
    });

    doc.querySelectorAll('wpt').forEach((wpt) => {
      const lat = Number(wpt.getAttribute('lat'));
      const lon = Number(wpt.getAttribute('lon'));
      const wName = wpt.querySelector('name')?.textContent?.trim() || 'Waypoint';
      const eleEl = wpt.querySelector('ele');
      const ele = eleEl ? Number(eleEl.textContent) : null;
      if (!Number.isNaN(lat) && !Number.isNaN(lon)) {
        waypoints.push({ lat, lon, name: wName, ele: Number.isNaN(ele) ? null : ele });
      }
    });
  } else {
    // Fallback liviano para entornos sin DOM (ej. tests unitarios en Node.js)
    const trkNameMatch =
      xmlText.match(/<trk\b[^>]*>[\s\S]*?<name>([^<]+)<\/name>/i) ||
      xmlText.match(/<metadata\b[^>]*>[\s\S]*?<name>([^<]+)<\/name>/i);
    if (trkNameMatch?.[1]?.trim()) name = trkNameMatch[1].trim();

    const trkRegex = /<(?:trkpt|rtept)\b[^>]*lat=["']([^"']+)["'][^>]*lon=["']([^"']+)["'][^>]*>([\s\S]*?)<\/(?:trkpt|rtept)>/gi;
    let m;
    while ((m = trkRegex.exec(xmlText)) !== null) {
      const lat = Number(m[1]);
      const lon = Number(m[2]);
      const eleMatch = m[3].match(/<ele>([^<]+)<\/ele>/i);
      const ele = eleMatch ? Number(eleMatch[1]) : null;
      if (!Number.isNaN(lat) && !Number.isNaN(lon)) {
        points.push([lat, lon, Number.isNaN(ele) ? null : ele]);
      }
    }

    const wptRegex = /<wpt\b[^>]*lat=["']([^"']+)["'][^>]*lon=["']([^"']+)["'][^>]*>([\s\S]*?)<\/wpt>/gi;
    while ((m = wptRegex.exec(xmlText)) !== null) {
      const lat = Number(m[1]);
      const lon = Number(m[2]);
      const wName = m[3].match(/<name>([^<]+)<\/name>/i)?.[1]?.trim() || 'Waypoint';
      const eleMatch = m[3].match(/<ele>([^<]+)<\/ele>/i);
      const ele = eleMatch ? Number(eleMatch[1]) : null;
      if (!Number.isNaN(lat) && !Number.isNaN(lon)) {
        waypoints.push({ lat, lon, name: wName, ele: Number.isNaN(ele) ? null : ele });
      }
    }
  }

  if (points.length === 0 && waypoints.length === 0) {
    throw new Error('No se encontraron puntos de track (<trkpt>) ni waypoints (<wpt>) en el archivo GPX.');
  }

  let distanceKm = 0;
  let ascentM = 0;
  let descentM = 0;
  let minEle = Infinity;
  let maxEle = -Infinity;
  let north = -90;
  let south = 90;
  let east = -180;
  let west = 180;

  for (let i = 0; i < points.length; i++) {
    const [lat, lon, ele] = points[i];
    if (lat > north) north = lat;
    if (lat < south) south = lat;
    if (lon > east) east = lon;
    if (lon < west) west = lon;

    if (typeof ele === 'number') {
      if (ele < minEle) minEle = ele;
      if (ele > maxEle) maxEle = ele;
    }

    if (i > 0) {
      const [prevLat, prevLon, prevEle] = points[i - 1];
      distanceKm += haversineKm(prevLat, prevLon, lat, lon);
      if (typeof ele === 'number' && typeof prevEle === 'number') {
        const diff = ele - prevEle;
        // Filtro anti-ruido de 2m para desnivel GPS
        if (diff > 2) ascentM += diff;
        else if (diff < -2) descentM += Math.abs(diff);
      }
    }
  }

  for (const w of waypoints) {
    if (w.lat > north) north = w.lat;
    if (w.lat < south) south = w.lat;
    if (w.lon > east) east = w.lon;
    if (w.lon < west) west = w.lon;
  }

  // Simplificación suave si un GPX es muy denso (> 2500 pts) para mantener rendimiento en móviles
  const simplifiedPoints =
    points.length > 2500
      ? points.filter((_, idx) => idx === 0 || idx === points.length - 1 || idx % Math.ceil(points.length / 2000) === 0)
      : points;

  return {
    id: generateUUID(),
    name,
    points: simplifiedPoints,
    pointCount: points.length,
    waypoints,
    distanceKm: Number(distanceKm.toFixed(2)),
    ascentM: Math.round(ascentM),
    descentM: Math.round(descentM),
    minEle: minEle === Infinity ? null : Math.round(minEle),
    maxEle: maxEle === -Infinity ? null : Math.round(maxEle),
    bounds: { north, south, east, west },
    visible: true,
    created_at: new Date().toISOString()
  };
}
