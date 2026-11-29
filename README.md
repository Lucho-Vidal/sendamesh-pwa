# SendaMesh PWA

**SendaMesh** es una Progressive Web App (*offline-first*) diseñada para trekking, montañismo y comunicaciones de emergencia sin señal celular.

## Características principales
- **100% Offline + Auto-actualización**: App Shell cacheado por Service Worker (`public/sw.js`) con persistencia local en **IndexedDB** y cola FIFO (`sync_queue`) con *backoff* exponencial. Al recuperar internet, verifica actualizaciones de la app y sincroniza bidireccionalmente con **Supabase**.
- **Botón Instalador PWA**: Instala SendaMesh como app nativa vía `beforeinstallprompt` (Android/Desktop) o guía asistida para iOS Safari.
- **Compatible con Radiofrecuencia Mesh (LoRa / Meshtastic BLE)**: Enlace Web Bluetooth al servicio GATT oficial de Meshtastic (`6ba1b218-15a8-461f-9fa8-5dcae273eafd`) y paquetes compactos `< 200 bytes`.
- **Ahorro de Batería con GPS del Reloj (BLE `0x1819`)**: Permite conectar un reloj/GPS externo por Bluetooth o ingresar coordenadas manuales del reloj sin encender el chip GNSS del celular.
- **Módulos de Montaña**: Novedades de Sendero, Directorio de Repetidoras VHF/UHF con Haversine y rumbo, Plan de Marcha con **QR offline**, Logística (Munter/Naismith + gas/agua) y **Comunidad & Apoyo** (propuestas de features con votos + **Cafecito** y **Mercado Pago**).

---

## 1. Configurar Supabase (Base de Datos PostGIS + RLS)
1. Creá un proyecto en [supabase.com](https://supabase.com).
2. Abrí **SQL Editor** y ejecutá el contenido completo de `supabase/migrations/20261128_init.sql`.
3. Copiá tu **Project URL** y **anon public key** desde *Project Settings → API*.

## 2. Configurar Credenciales y Links de Apoyo
Editá `public/js/config.js`:
- `SUPABASE_URL` y `SUPABASE_ANON_KEY`
- `SUPPORT.CAFECITO_URL`, `SUPPORT.MERCADOPAGO_REFUGIO_URL`, `SUPPORT.MERCADOPAGO_GARRAFA_URL` y `SUPPORT.MERCADOPAGO_ALIAS`.

> Mientras estén los valores placeholder, la app funciona en **Modo Explorador Offline** con datos reales de referencia (El Chaltén, Bariloche, Mendoza).

## 3. Probar en Local y Correr Tests
```bash
# Ejecutar tests unitarios
node --test tests/core.test.mjs

# Servir la PWA localmente
python3 -m http.server 8080 -d public
```

## 4. Desplegar en Firebase Hosting
```bash
npm install -g firebase-tools
firebase login
# Editá .firebaserc con tu Project ID de Firebase
firebase deploy --only hosting
```
