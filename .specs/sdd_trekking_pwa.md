# SendaMesh — Especificación de Diseño de Software (SDD)

## 1. Visión General
**SendaMesh** es una Progressive Web App (PWA) *offline-first* pensada para montañismo, trekking de travesía y comunicaciones de emergencia en zonas sin cobertura celular.

### Principios de Diseño
- **Offline-First Real**: Toda lectura y escritura impacta primero en **IndexedDB** local y se encola en `sync_queue` (FIFO).
- **Actualización Automática con Conexión**: Al detectar conectividad (`navigator.onLine` + *ping* a Supabase), SendaMesh:
  1. Verifica nuevas versiones del *Service Worker* (`registration.update()`) y avisa al usuario para actualizar la app sin perder datos locales.
  2. Sincroniza bidireccionalmente con **Supabase** (empuja la cola pendiente con *backoff* exponencial y descarga las novedades recientes de repetidoras, senderos, feedback y planes propios).
- **Ahorro de Batería mediante GPS Externo (Reloj BLE / Nodo Mesh)**: Permite seleccionar como fuente de coordenadas un reloj inteligente compatible con BLE Location & Navigation (`0x1819`), un nodo GPS Meshtastic por Bluetooth o coordenadas manuales, evitando activar el chip GNSS interno del teléfono.
- **Compatibilidad Mesh Radiofrecuencia (LoRa / Meshtastic)**: Módulo dedicado con Web Bluetooth API para vincular nodos Meshtastic (`6ba1b218-15a8-461f-9fa8-5dcae273eafd`), enviar balizas compactas de posición/SOS/sendero (< 200 bytes) y monitorear nodos cercanos sin señal celular.

## 2. Módulos
1. **Senderos (`trail-reports.js`)**: Reportes georreferenciados con caducidad (`expires_at`), categorías (`WATER_SOURCE`, `BLOCKED_TRAIL`, `CAMP_SITE`, `HAZARD`, `SHELTER`) y caudal de agua.
2. **Radio VHF y Mesh (`radio-directory.js` + `ble-mesh.js`)**: Directorio de repetidoras VHF/UHF con *offset* calculado, subtonos CTCSS/DCS, distancia y rumbo (Haversine) + consola de enlace **Mesh LoRa BLE**.
3. **Plan de Marcha y Rescate (`dispatch.js` + `qr-generator.js`)**: Registro de expedición, contador *dead-drop* y generador de código QR 100% offline.
4. **Logística (`logistics.js`)**: Estimación de tiempos de marcha (Munter/Naismith) y cálculo de consumo de gas/agua por altura y días.
5. **Comunidad y Apoyo (`community.js`)**: Buzón de feedback y *feature requests* con votación + sección de apoyo voluntario (Cafecito y Mercado Pago).
