/**
 * Utilidades geoespaciales: Haversine, rumbo/azimut, coordenadas y PostGIS GeoJSON/WKT.
 */

const EARTH_RADIUS_KM = 6371.0088;

export function toRadians(deg) {
  return (deg * Math.PI) / 180;
}

export function toDegrees(rad) {
  return (rad * 180) / Math.PI;
}

/**
 * Calcula la distancia en kilómetros entre dos puntos (Haversine).
 */
export function haversineKm(lat1, lon1, lat2, lon2) {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

/**
 * Calcula el rumbo inicial (azimut 0-359°) desde punto 1 hacia punto 2.
 */
export function calculateBearing(lat1, lon1, lat2, lon2) {
  const phi1 = toRadians(lat1);
  const phi2 = toRadians(lat2);
  const dLambda = toRadians(lon2 - lon1);
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  const brng = (toDegrees(Math.atan2(y, x)) + 360) % 360;
  return Math.round(brng);
}

/**
 * Convierte un ángulo en grados (0-359) a punto cardinal (N, NE, E, SE, S, SO, O, NO).
 */
export function bearingToCardinal(deg) {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return dirs[idx];
}

/**
 * Formatea coordenadas en grados decimales con 4-5 decimales.
 */
export function formatCoords(lat, lon, decimals = 4) {
  if (typeof lat !== 'number' || typeof lon !== 'number' || Number.isNaN(lat) || Number.isNaN(lon)) {
    return 'Sin coordenadas';
  }
  const latDir = lat >= 0 ? 'N' : 'S';
  const lonDir = lon >= 0 ? 'E' : 'O';
  return `${Math.abs(lat).toFixed(decimals)}°${latDir}, ${Math.abs(lon).toFixed(decimals)}°${lonDir}`;
}

/**
 * Formatea distancia en m (< 1 km) o km.
 */
export function formatDistance(km) {
  if (typeof km !== 'number' || Number.isNaN(km)) return '—';
  if (km < 1) return `${Math.round(km * 1000)} m`;
  if (km < 10) return `${km.toFixed(1)} km`;
  return `${Math.round(km)} km`;
}

/**
 * Convierte lat/lon a formato GeoJSON Point compatible con PostGIS / Supabase.
 */
export function toGeoJSONPoint(lat, lon) {
  return {
    type: 'Point',
    coordinates: [Number(lon), Number(lat)]
  };
}

/**
 * Convierte lat/lon a formato EWKT para PostGIS.
 */
export function toEWKTPoint(lat, lon) {
  return `SRID=4326;POINT(${Number(lon)} ${Number(lat)})`;
}

/**
 * Extrae { lat, lon } desde un objeto GeoJSON Point, un string WKT o { lat, lon }.
 */
export function extractLatLon(location) {
  if (!location) return null;
  if (typeof location === 'object') {
    if (Array.isArray(location.coordinates) && location.coordinates.length >= 2) {
      return { lat: Number(location.coordinates[1]), lon: Number(location.coordinates[0]) };
    }
    if (typeof location.lat === 'number' && typeof location.lon === 'number') {
      return { lat: location.lat, lon: location.lon };
    }
  }
  if (typeof location === 'string') {
    const match = location.match(/POINT\s*\(\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s*\)/i);
    if (match) {
      return { lat: Number(match[2]), lon: Number(match[1]) };
    }
  }
  return null;
}

/**
 * Generador UUID v4 compatible con navegadores modernos y entornos offline.
 */
export function generateUUID() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}
