/**
 * Gestor de Fuentes GPS con Ahorro de Batería.
 *
 * Permite elegir entre:
 *  - 'watch_ble': Reloj o GPS externo vía Bluetooth (BLE Location & Navigation 0x1819)
 *                 o coordenadas GPS de un nodo Mesh LoRa conectado (no despierta el GNSS del celular).
 *  - 'phone_eco': GPS del celular en modo bajo consumo (cached / baja precisión).
 *  - 'phone_high': GPS del celular en alta precisión (solo cuando se necesita).
 *  - 'manual': Coordenadas ingresadas manualmente desde la pantalla del reloj (0% gasto GNSS).
 */

const STORAGE_KEY = 'sendamesh_gps_state_v1';
const BLE_LN_SERVICE = 0x1819; // Bluetooth SIG Location and Navigation Service
const BLE_LN_CHAR = 0x2a67;    // Location and Speed Characteristic

const DEFAULT_POSITION = {
  lat: -38.4161,
  lon: -66.6167,
  elevation: null,
  accuracy: null,
  source: 'default',
  label: 'Sin ubicación aún',
  hasRealFix: false,
  timestamp: 0
};

class GPSManager {
  constructor() {
    this.mode = 'phone_eco'; // Arranca en GPS Eco para ubicar al usuario sin drenar batería
    this.position = { ...DEFAULT_POSITION };
    this.bleDevice = null;
    this.bleCharacteristic = null;
    this.bleConnected = false;
    this.bleDeviceName = '';
    this._loadState();
  }

  _loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed.mode) this.mode = parsed.mode;
        if (
          parsed.position &&
          typeof parsed.position.lat === 'number' &&
          parsed.position.label !== 'El Chaltén (Referencia)'
        ) {
          this.position = { hasRealFix: true, ...parsed.position };
        }
      }
    } catch {
      // Ignorar errores de almacenamiento privado
    }
  }

  _saveState() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ mode: this.mode, position: this.position })
      );
    } catch {
      // Ignorar
    }
  }

  _emitUpdate() {
    this._saveState();
    window.dispatchEvent(
      new CustomEvent('sendamesh:gps-updated', {
        detail: this.getStatus()
      })
    );
  }

  isWebBluetoothSupported() {
    return typeof navigator !== 'undefined' && Boolean(navigator.bluetooth);
  }

  getStatus() {
    return {
      mode: this.mode,
      position: { ...this.position },
      bleConnected: this.bleConnected,
      bleDeviceName: this.bleDeviceName,
      bleSupported: this.isWebBluetoothSupported()
    };
  }

  setMode(newMode) {
    const valid = ['watch_ble', 'phone_eco', 'phone_high', 'manual'];
    if (!valid.includes(newMode)) return;
    this.mode = newMode;
    this._emitUpdate();
  }

  setManualPosition(lat, lon, elevation = null, label = 'Reloj / Manual') {
    if (Number.isNaN(Number(lat)) || Number.isNaN(Number(lon))) {
      throw new Error('Coordenadas inválidas');
    }
    this.position = {
      lat: Number(lat),
      lon: Number(lon),
      elevation: elevation !== null && elevation !== '' ? Number(elevation) : this.position.elevation,
      accuracy: null,
      source: 'manual',
      label,
      hasRealFix: true,
      timestamp: Date.now()
    };
    this._emitUpdate();
    return this.position;
  }

  /**
   * Permite inyectar coordenadas recibidas desde un nodo Mesh LoRa conectado por BLE.
   */
  updateFromMeshNode(lat, lon, elevation = null, nodeName = 'Nodo Mesh GPS') {
    this.position = {
      lat: Number(lat),
      lon: Number(lon),
      elevation: elevation !== null ? Number(elevation) : this.position.elevation,
      accuracy: 5,
      source: 'watch_ble',
      label: `${nodeName} (BLE)`,
      hasRealFix: true,
      timestamp: Date.now()
    };
    this._emitUpdate();
  }

  /**
   * Conecta a un reloj deportivo o receptor GPS externo vía Bluetooth Low Energy
   * usando el estándar Location and Navigation Service (0x1819).
   */
  async connectWatchBLE() {
    if (!this.isWebBluetoothSupported()) {
      throw new Error(
        'Tu navegador no soporta Web Bluetooth (usá Chrome en Android/Desktop, o ingresá las coordenadas del reloj en Modo Manual).'
      );
    }

    const device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [BLE_LN_SERVICE] }],
      optionalServices: [BLE_LN_SERVICE, 'battery_service']
    });

    device.addEventListener('gattserverdisconnected', () => {
      this.bleConnected = false;
      this.bleCharacteristic = null;
      this._emitUpdate();
    });

    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(BLE_LN_SERVICE);
    const char = await service.getCharacteristic(BLE_LN_CHAR);

    await char.startNotifications();
    char.addEventListener('characteristicvaluechanged', (event) => {
      const parsed = this.parseBLELocationAndSpeed(event.target.value);
      if (parsed && parsed.lat !== null && parsed.lon !== null) {
        this.position = {
          lat: parsed.lat,
          lon: parsed.lon,
          elevation: parsed.elevation ?? this.position.elevation,
          accuracy: 5,
          source: 'watch_ble',
          label: `${device.name || 'Reloj GPS'} (BLE)`,
          hasRealFix: true,
          timestamp: Date.now()
        };
        this._emitUpdate();
      }
    });

    this.bleDevice = device;
    this.bleCharacteristic = char;
    this.bleConnected = true;
    this.bleDeviceName = device.name || 'Reloj GPS BLE';
    this.mode = 'watch_ble';
    this._emitUpdate();

    return { name: this.bleDeviceName };
  }

  disconnectWatchBLE() {
    if (this.bleDevice && this.bleDevice.gatt?.connected) {
      this.bleDevice.gatt.disconnect();
    }
    this.bleConnected = false;
    this.bleDevice = null;
    this.bleCharacteristic = null;
    this.bleDeviceName = '';
    this._emitUpdate();
  }

  /**
   * Decodifica el paquete binario Bluetooth SIG Location and Speed (UUID 0x2A67).
   */
  parseBLELocationAndSpeed(dataView) {
    if (!dataView || dataView.byteLength < 2) return null;
    const flags = dataView.getUint16(0, true);
    let offset = 2;

    const hasSpeed = (flags & 0x0001) !== 0;
    const hasTotalDistance = (flags & 0x0002) !== 0;
    const hasLocation = (flags & 0x0004) !== 0;
    const hasElevation = (flags & 0x0008) !== 0;

    if (hasSpeed) offset += 2;
    if (hasTotalDistance) offset += 3;

    let lat = null;
    let lon = null;
    let elevation = null;

    if (hasLocation && offset + 8 <= dataView.byteLength) {
      lat = dataView.getInt32(offset, true) / 1e7;
      lon = dataView.getInt32(offset + 4, true) / 1e7;
      offset += 8;
    }

    if (hasElevation && offset + 3 <= dataView.byteLength) {
      let rawElev =
        dataView.getUint8(offset) |
        (dataView.getUint8(offset + 1) << 8) |
        (dataView.getUint8(offset + 2) << 16);
      if (rawElev & 0x800000) rawElev |= 0xff000000;
      elevation = Math.round(rawElev / 100);
    }

    return { lat, lon, elevation };
  }

  /**
   * Obtiene la posición actual respetando la fuente seleccionada para cuidar la batería.
   */
  async getCurrentPosition({ forceRefresh = false } = {}) {
    if (this.mode === 'watch_ble' || this.mode === 'manual') {
      return { ...this.position };
    }

    if (!('geolocation' in navigator)) {
      return { ...this.position };
    }

    const highAccuracy = this.mode === 'phone_high';
    const maxAge = forceRefresh ? 0 : highAccuracy ? 15000 : 120000;

    return new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          this.position = {
            lat: Number(pos.coords.latitude.toFixed(6)),
            lon: Number(pos.coords.longitude.toFixed(6)),
            elevation: pos.coords.altitude ? Math.round(pos.coords.altitude) : this.position.elevation,
            accuracy: Math.round(pos.coords.accuracy),
            source: this.mode,
            label: highAccuracy ? 'GPS Celular (Alta)' : 'GPS Celular (Eco)',
            hasRealFix: true,
            timestamp: Date.now()
          };
          this._emitUpdate();
          resolve({ ...this.position });
        },
        (err) => reject(new Error(`No se pudo obtener GPS del celular: ${err.message}`)),
        {
          enableHighAccuracy: highAccuracy,
          timeout: highAccuracy ? 12000 : 8000,
          maximumAge: maxAge
        }
      );
    });
  }
}

export const gpsManager = new GPSManager();
