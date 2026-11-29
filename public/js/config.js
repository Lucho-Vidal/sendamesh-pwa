/**
 * Configuración centralizada de SendaMesh PWA.
 *
 * Reemplazá los valores placeholder con tus credenciales reales de Supabase
 * y tus enlaces de Cafecito / Mercado Pago antes de ejecutar `firebase deploy`.
 * Mientras los valores sean placeholders, SendaMesh opera en Modo Explorador Offline
 * con datos reales de referencia precargados en IndexedDB.
 */
export const APP_CONFIG = {
  APP_NAME: 'SendaMesh',
  APP_VERSION: '1.0.0',

  // Supabase (Settings -> API en tu proyecto de Supabase)
  SUPABASE_URL: 'https://YOUR-PROJECT-ID.supabase.co',
  SUPABASE_ANON_KEY: 'YOUR_SUPABASE_ANON_KEY',

  // Intervalo de chequeo automático de actualizaciones cuando hay conexión (ms)
  AUTO_SYNC_INTERVAL_MS: 5 * 60 * 1000, // 5 minutos

  // Enlaces de colaboración comunitaria (editá con tus cuentas reales)
  SUPPORT: {
    CAFECITO_URL: 'https://cafecito.app/sendamesh',
    MERCADOPAGO_REFUGIO_URL: 'https://link.mercadopago.com.ar/sendamesh',
    MERCADOPAGO_GARRAFA_URL: 'https://link.mercadopago.com.ar/sendamesh',
    MERCADOPAGO_ALIAS: 'sendamesh.mp',
    MERCADOPAGO_TITULAR: 'Proyecto SendaMesh (Código Abierto)',
    GITHUB_URL: 'https://github.com/sendamesh'
  },

  // Parámetros por defecto para radio Mesh LoRa (Meshtastic / Argentina 915 MHz ANZ/US)
  MESH_DEFAULTS: {
    REGION: 'US/AR 915 MHz',
    PRESET: 'LongFast',
    CHANNEL_NAME: 'SendaMesh-AR',
    MAX_PAYLOAD_BYTES: 200
  }
};

export function isSupabaseConfigured() {
  return (
    Boolean(APP_CONFIG.SUPABASE_URL) &&
    Boolean(APP_CONFIG.SUPABASE_ANON_KEY) &&
    !APP_CONFIG.SUPABASE_URL.includes('YOUR-PROJECT-ID') &&
    !APP_CONFIG.SUPABASE_ANON_KEY.includes('YOUR_SUPABASE_ANON_KEY')
  );
}
