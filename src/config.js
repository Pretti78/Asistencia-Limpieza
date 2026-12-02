'use strict';
const path = require('node:path');

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const env = process.env;
// Railway define estas variables; si hay un volumen conectado, informa dónde está montado.
const onRailway = Boolean(env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_ENVIRONMENT || env.RAILWAY_PROJECT_ID);
const volumePath = env.RAILWAY_VOLUME_MOUNT_PATH || '';

function defaultDbFile() {
  if (volumePath) return path.join(volumePath, 'asistencia.db');
  return path.join(__dirname, '..', 'data', 'asistencia.db');
}

// Permite fijar el puerto por línea de comandos (`node src/server.js --port=8001`);
// tiene prioridad sobre la variable PORT. Se usa en railway.json.
function argPort() {
  const arg = process.argv.find((a) => a.startsWith('--port='));
  return arg ? arg.slice('--port='.length) : undefined;
}

const config = {
  port: num(argPort() ?? env.PORT, 3000),
  dbFile: env.DB_FILE || defaultDbFile(),
  timezone: env.APP_TIMEZONE || 'America/Argentina/Buenos_Aires',
  appName: env.APP_NAME || 'Asistencia Limpieza',
  // Una entrada sin salida más vieja que esto se considera "sin salida" (olvido)
  // y no bloquea una nueva entrada.
  maxShiftHours: num(env.MAX_SHIFT_HOURS, 16),
  // Detrás de un proxy con HTTPS (Railway, Render, Nginx...) hace falta para conocer
  // la IP real de cada usuario. En Railway se activa solo.
  trustProxy: env.TRUST_PROXY ? env.TRUST_PROXY === '1' : onRailway,
  onRailway,
  hasVolume: Boolean(volumePath),
  // En Railway, sin volumen la base se recrea (vacía) en cada deploy.
  persistentStorage: !onRailway || Boolean(volumePath) || Boolean(env.DB_FILE),
};

// Falla rápido si la zona horaria no es válida.
new Intl.DateTimeFormat('es', { timeZone: config.timezone });

module.exports = config;
