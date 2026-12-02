'use strict';
const config = require('./config');
const { openDb } = require('./db');
const { ensureAdmin } = require('./auth');
const { createApp } = require('./app');

const db = openDb(config.dbFile);

const created = ensureAdmin(db, { username: config.adminUser, password: config.adminPassword });
if (created) {
  console.log('──────────────────────────────────────────────');
  console.log(' Se creó el usuario administrador inicial:');
  console.log(`   Usuario:    ${created.username}`);
  if (created.generated) {
    console.log(`   Contraseña: ${created.password}`);
    console.log(' Guardala y cambiala desde el panel (pestaña "Cuenta").');
  } else {
    console.log('   Contraseña: la definida en ADMIN_PASSWORD');
  }
  console.log('──────────────────────────────────────────────');
}

const app = createApp({ db, config });
const server = app.listen(config.port, () => {
  console.log(`${config.appName} escuchando en http://localhost:${config.port}`);
  console.log(`  Fichaje:        http://localhost:${config.port}/`);
  console.log(`  Administración: http://localhost:${config.port}/admin`);
  console.log(`  Zona horaria:   ${config.timezone}`);
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
