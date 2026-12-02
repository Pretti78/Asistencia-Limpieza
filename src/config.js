'use strict';
const path = require('node:path');

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const config = {
  port: num(process.env.PORT, 3000),
  dbFile: process.env.DB_FILE || path.join(__dirname, '..', 'data', 'asistencia.db'),
  timezone: process.env.APP_TIMEZONE || 'America/Argentina/Buenos_Aires',
  appName: process.env.APP_NAME || 'Asistencia Limpieza',
  // Una entrada sin salida más vieja que esto se considera "sin salida" (olvido)
  // y no bloquea una nueva entrada.
  maxShiftHours: num(process.env.MAX_SHIFT_HOURS, 16),
  trustProxy: process.env.TRUST_PROXY === '1',
  adminUser: process.env.ADMIN_USER || 'admin',
  adminPassword: process.env.ADMIN_PASSWORD || '',
};

// Falla rápido si la zona horaria no es válida.
new Intl.DateTimeFormat('es', { timeZone: config.timezone });

module.exports = config;
