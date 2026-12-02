'use strict';
const config = require('./config');
const { openDb } = require('./db');
const { ensureAdmin } = require('./auth');
const { createApp } = require('./app');

if (!config.persistentStorage) {
  console.warn('⚠️  ATENCIÓN: no hay un volumen persistente conectado.');
  console.warn('   Los datos (empleados y registros) se BORRAN en cada deploy.');
  console.warn('   En Railway: agregá un Volume a este servicio (por ejemplo en /data).');
}

const db = openDb(config.dbFile);
console.log(`Base de datos: ${config.dbFile}`);

if (ensureAdmin(db)) {
  console.log('Se creó el usuario "admin" con la contraseña inicial. Cambiala desde el panel (pestaña "Cuenta").');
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
