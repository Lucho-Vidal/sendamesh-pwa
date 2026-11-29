/**
 * Motor de Navegación de Senderos estilo Waze + Controlador de Brújula (100% Offline).
 *
 * Calcula en tiempo real sobre cualquier track .GPX:
 * - Distancia al sendero y alerta de desvío (> 45 m) con rumbo de retorno.
 * - Rumbo objetivo hacia el próximo tramo del sendero (~80 m adelante).
 * - Distancia restante (km), desnivel positivo restante (m+) y próximo waypoint.
 * - Brújula magnética en móviles (DeviceOrientationEvent / webkitCompassHeading).
 */

import { haversineKm, calculateBearing, bearingToCardinal } from '../utils/geo.js';

export const OFF_TRAIL_THRESHOLD_M = 45;

/**
 * Calcula el estado de navegación en vivo de una posición GPS respecto a un track GPX.
 */
export function computeTrackNavigation(position, track) {
  if (!position || !track || !Array.isArray(track.points) || track.points.length < 2) {
    return null;
  }

  const pts = track.points;
  const lat = Number(position.lat);
  const lon = Number(position.lon);

  // 1. Encontrar el punto más cercano del track
  let nearestIdx = 0;
  let minKm = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const d = haversineKm(lat, lon, pts[i][0], pts[i][1]);
    if (d < minKm) {
      minKm = d;
      nearestIdx = i;
    }
  }

  const offTrailMeters = Math.round(minKm * 1000);
  const isOffTrail = offTrailMeters > OFF_TRAIL_THRESHOLD_M;

  // 2. Punto lookahead (~80m adelante sobre el track) para una flecha de rumbo estable
  let lookaheadIdx = nearestIdx;
  let accLookKm = 0;
  while (lookaheadIdx < pts.length - 1 && accLookKm < 0.08) {
    accLookKm += haversineKm(
      pts[lookaheadIdx][0],
      pts[lookaheadIdx][1],
      pts[lookaheadIdx + 1][0],
      pts[lookaheadIdx + 1][1]
    );
    lookaheadIdx++;
  }

  const targetPt = isOffTrail ? pts[nearestIdx] : pts[lookaheadIdx];
  const targetBearing = calculateBearing(lat, lon, targetPt[0], targetPt[1]);
  const targetCardinal = bearingToCardinal(targetBearing);

  // 3. Calcular distancia restante y desnivel positivo restante desde nearestIdx hasta el final
  let remainingKm = 0;
  let remainingAscentM = 0;
  for (let i = nearestIdx; i < pts.length - 1; i++) {
    remainingKm += haversineKm(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
    const e1 = pts[i][2];
    const e2 = pts[i + 1][2];
    if (typeof e1 === 'number' && typeof e2 === 'number' && e2 - e1 > 2) {
      remainingAscentM += e2 - e1;
    }
  }

  const totalKm = Math.max(0.01, Number(track.distanceKm) || remainingKm);
  const progressPct = Math.max(0, Math.min(100, Math.round(((totalKm - remainingKm) / totalKm) * 100)));

  // 4. Próximo waypoint más cercano (si el track tiene waypoints)
  let nextWaypoint = null;
  if (Array.isArray(track.waypoints) && track.waypoints.length > 0) {
    let bestWpt = null;
    let bestDist = Infinity;
    for (const w of track.waypoints) {
      const d = haversineKm(lat, lon, w.lat, w.lon);
      // Ignorar waypoints ya pasados muy cerca (< 25 m) salvo que sea el único
      if (d < bestDist && (d >= 0.025 || track.waypoints.length === 1)) {
        bestDist = d;
        bestWpt = w;
      }
    }
    if (bestWpt) {
      const wBrng = calculateBearing(lat, lon, bestWpt.lat, bestWpt.lon);
      nextWaypoint = {
        name: bestWpt.name,
        distanceKm: Number(bestDist.toFixed(2)),
        bearing: wBrng,
        cardinal: bearingToCardinal(wBrng)
      };
    }
  }

  return {
    nearestIdx,
    offTrailMeters,
    isOffTrail,
    targetBearing,
    targetCardinal,
    remainingKm: Number(remainingKm.toFixed(2)),
    remainingAscentM: Math.round(remainingAscentM),
    progressPct,
    nextWaypoint
  };
}

/**
 * Controlador de Brújula magnética del dispositivo (iOS + Android).
 */
class CompassController {
  constructor() {
    this.heading = null;
    this.active = false;
    this._listener = null;
  }

  isSupported() {
    return typeof window !== 'undefined' && 'DeviceOrientationEvent' in window;
  }

  getStatus() {
    return {
      supported: this.isSupported(),
      active: this.active,
      heading: this.heading,
      cardinal: this.heading !== null ? bearingToCardinal(this.heading) : null
    };
  }

  async start() {
    if (!this.isSupported()) {
      throw new Error('Este dispositivo no cuenta con sensor de brújula. Se usará el rumbo GPS cardinal.');
    }

    // iOS 13+ requiere permiso explícito tras interacción del usuario
    if (typeof window.DeviceOrientationEvent.requestPermission === 'function') {
      const perm = await window.DeviceOrientationEvent.requestPermission();
      if (perm !== 'granted') {
        throw new Error('Permiso de brújula denegado por el usuario.');
      }
    }

    if (this.active) return this.getStatus();

    this._listener = (event) => {
      let deg = null;
      if (typeof event.webkitCompassHeading === 'number') {
        deg = event.webkitCompassHeading;
      } else if (typeof event.alpha === 'number' && event.alpha !== null) {
        deg = (360 - event.alpha) % 360;
      }
      if (deg !== null && !Number.isNaN(deg)) {
        this.heading = Math.round((deg + 360) % 360);
        window.dispatchEvent(
          new CustomEvent('sendamesh:compass-updated', { detail: this.getStatus() })
        );
      }
    };

    window.addEventListener('deviceorientationabsolute', this._listener, true);
    window.addEventListener('deviceorientation', this._listener, true);
    this.active = true;
    return this.getStatus();
  }

  stop() {
    if (this._listener) {
      window.removeEventListener('deviceorientationabsolute', this._listener, true);
      window.removeEventListener('deviceorientation', this._listener, true);
      this._listener = null;
    }
    this.active = false;
  }
}

export const compass = new CompassController();
