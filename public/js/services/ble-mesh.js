/**
 * Servicio de Radiofrecuencia Mesh (LoRa / Meshtastic vía Web Bluetooth).
 *
 * Compatible con nodos Meshtastic estándar (Heltec, T-Beam, RAK WisBlock, T-Echo)
 * usando el servicio GATT oficial 6ba1b218-15a8-461f-9fa8-5dcae273eafd.
 * Incluye codificador compacto de paquetes SendaMesh (< 200 bytes para aire LoRa)
 * y modo offline/simulación cuando el navegador no dispone de Web Bluetooth.
 */

import { APP_CONFIG } from '../config.js';
import { gpsManager } from './gps-manager.js';

export const MESHTASTIC_UUIDS = {
  SERVICE: '6ba1b218-15a8-461f-9fa8-5dcae273eafd',
  TORADIO: 'f75c10d0-20c7-4d87-95d7-a52e963d780c',
  FROMRADIO: '2c55e69e-4993-11ed-b878-0242ac120002',
  FROMNUM: 'ed9da18c-a800-4f66-a670-aa7547e34453'
};

const MESH_LOG_KEY = 'sendamesh_mesh_log_v1';

/**
 * Formatea un paquete compacto optimizado para enlace LoRa (máximo 200 bytes).
 * Tipos: 'POS' (baliza), 'SOS' (emergencia), 'WTR' (agua/sendero), 'TXT' (mensaje libre).
 */
export function buildMeshPacket({ type = 'TXT', callsign = 'SM', lat, lon, elevation, message = '' }) {
  const cleanCall = String(callsign || 'SM').replace(/\|/g, '').trim().slice(0, 12);
  const cleanMsg = String(message || '').replace(/\|/g, ' ').replace(/\s+/g, ' ').trim();
  const coords =
    typeof lat === 'number' && typeof lon === 'number'
      ? `${lat.toFixed(4)},${lon.toFixed(4)}${elevation ? `,${Math.round(elevation)}m` : ''}`
      : '';

  const header = `SM|${type}|${cleanCall}|${coords}|`;
  const encoder = new TextEncoder();
  const maxBytes = APP_CONFIG.MESH_DEFAULTS.MAX_PAYLOAD_BYTES;

  let payload = header + cleanMsg;
  while (encoder.encode(payload).length > maxBytes && payload.length > header.length) {
    payload = payload.slice(0, -1);
  }

  return {
    payload,
    bytes: encoder.encode(payload).length,
    maxBytes
  };
}

/**
 * Parsea un paquete compacto SendaMesh recibido por radio LoRa.
 */
export function parseMeshPacket(rawText) {
  if (!rawText || !rawText.startsWith('SM|')) return null;
  const parts = rawText.split('|');
  if (parts.length < 5) return null;
  const [, type, callsign, coordsRaw, ...msgParts] = parts;
  let lat = null;
  let lon = null;
  let elevation = null;
  if (coordsRaw) {
    const [la, lo, el] = coordsRaw.split(',');
    if (la && lo) {
      lat = Number(la);
      lon = Number(lo);
    }
    if (el) elevation = parseInt(el, 10);
  }
  return {
    type,
    callsign,
    lat,
    lon,
    elevation,
    message: msgParts.join('|')
  };
}

class BLEMeshService {
  constructor() {
    this.device = null;
    this.toRadioChar = null;
    this.fromRadioChar = null;
    this.fromNumChar = null;
    this.connected = false;
    this.nodeName = '';
    this.channel = APP_CONFIG.MESH_DEFAULTS.CHANNEL_NAME;
    this.preset = APP_CONFIG.MESH_DEFAULTS.PRESET;
    this.messages = this._loadMessages();
    this.nodes = [
      { id: '!a1b2c3d4', name: 'NODO-FITZROY-RPT', role: 'ROUTER', snr: 8.5, rssi: -89, hops: 0, battery: 94, lastHeard: 'Hace 4 min' },
      { id: '!9f8e7d6c', name: 'REF-FREY-LORA', role: 'REPEATER', snr: 5.2, rssi: -102, hops: 1, battery: 82, lastHeard: 'Hace 12 min' },
      { id: '!44aa22bb', name: 'LU4-PATAGONIA', role: 'CLIENT', snr: 1.8, rssi: -111, hops: 2, battery: 67, lastHeard: 'Hace 28 min' }
    ];
  }

  _loadMessages() {
    try {
      const raw = localStorage.getItem(MESH_LOG_KEY);
      if (raw) return JSON.parse(raw);
    } catch {
      // Ignorar
    }
    return [
      {
        id: 'seed-mesh-1',
        direction: 'RX',
        from: 'NODO-FITZROY-RPT',
        type: 'WTR',
        payload: 'SM|WTR|FITZROY|-49.2761,-72.9712,760m|Arroyo Poincenot con buen caudal',
        timestamp: Date.now() - 1000 * 60 * 35,
        hops: 1
      }
    ];
  }

  _saveMessages() {
    try {
      localStorage.setItem(MESH_LOG_KEY, JSON.stringify(this.messages.slice(0, 40)));
    } catch {
      // Ignorar
    }
  }

  _emitChange() {
    window.dispatchEvent(new CustomEvent('sendamesh:mesh-updated', { detail: this.getStatus() }));
  }

  isSupported() {
    return typeof navigator !== 'undefined' && Boolean(navigator.bluetooth);
  }

  getStatus() {
    return {
      supported: this.isSupported(),
      connected: this.connected,
      nodeName: this.nodeName,
      channel: this.channel,
      preset: this.preset,
      region: APP_CONFIG.MESH_DEFAULTS.REGION,
      nodes: this.nodes,
      messages: this.messages
    };
  }

  async connectNode() {
    if (!this.isSupported()) {
      throw new Error(
        'Web Bluetooth no está disponible en este navegador. Usá Chrome en Android/Desktop para vincular un nodo Meshtastic BLE.'
      );
    }

    const device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [MESHTASTIC_UUIDS.SERVICE] }],
      optionalServices: [MESHTASTIC_UUIDS.SERVICE]
    });

    device.addEventListener('gattserverdisconnected', () => {
      this.connected = false;
      this.toRadioChar = null;
      this.fromRadioChar = null;
      this.fromNumChar = null;
      this._emitChange();
    });

    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(MESHTASTIC_UUIDS.SERVICE);
    this.toRadioChar = await service.getCharacteristic(MESHTASTIC_UUIDS.TORADIO);
    this.fromRadioChar = await service.getCharacteristic(MESHTASTIC_UUIDS.FROMRADIO);
    this.fromNumChar = await service.getCharacteristic(MESHTASTIC_UUIDS.FROMNUM);

    await this.fromNumChar.startNotifications();
    this.fromNumChar.addEventListener('characteristicvaluechanged', () => {
      this._drainFromRadio().catch(() => {});
    });

    this.device = device;
    this.connected = true;
    this.nodeName = device.name || 'Nodo Meshtastic BLE';
    this._emitChange();
    return { nodeName: this.nodeName };
  }

  disconnectNode() {
    if (this.device && this.device.gatt?.connected) {
      this.device.gatt.disconnect();
    }
    this.connected = false;
    this.device = null;
    this.nodeName = '';
    this._emitChange();
  }

  async _drainFromRadio() {
    if (!this.fromRadioChar) return;
    const value = await this.fromRadioChar.readValue();
    if (!value || value.byteLength === 0) return;

    const bytes = new Uint8Array(value.buffer);
    const decoded = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    const match = decoded.match(/SM\|[A-Z]{3}\|[^\x00-\x1F]+/);
    if (match) {
      const parsed = parseMeshPacket(match[0]);
      if (parsed && parsed.lat && parsed.lon && parsed.type === 'POS') {
        gpsManager.updateFromMeshNode(parsed.lat, parsed.lon, parsed.elevation, parsed.callsign);
      }
      this.messages.unshift({
        id: `rx-${Date.now()}`,
        direction: 'RX',
        from: parsed?.callsign || this.nodeName,
        type: parsed?.type || 'TXT',
        payload: match[0],
        timestamp: Date.now(),
        hops: 0
      });
      this._saveMessages();
      this._emitChange();
    }
  }

  /**
   * Envía un paquete compacto al nodo Meshtastic conectado (o lo registra en la consola offline).
   */
  async sendPacket({ type = 'TXT', callsign = 'SM', message = '' }) {
    const pos = gpsManager.getStatus().position;
    const packet = buildMeshPacket({
      type,
      callsign,
      lat: pos.lat,
      lon: pos.lon,
      elevation: pos.elevation,
      message
    });

    let transmitted = false;
    if (this.connected && this.toRadioChar) {
      const encoded = new TextEncoder().encode(packet.payload);
      await this.toRadioChar.writeValue(encoded);
      transmitted = true;
    }

    const entry = {
      id: `tx-${Date.now()}`,
      direction: 'TX',
      from: callsign || 'YO',
      type,
      payload: packet.payload,
      bytes: packet.bytes,
      transmitted,
      timestamp: Date.now(),
      hops: 0
    };

    this.messages.unshift(entry);
    this._saveMessages();
    this._emitChange();
    return entry;
  }
}

export const bleMesh = new BLEMeshService();
