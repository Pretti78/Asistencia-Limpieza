'use strict';
// Uso: npm run reset-admin -- <usuario> <nueva-contraseña>
// Crea el administrador si no existe o le cambia la contraseña, y cierra sus sesiones.
const config = require('./config');
const { openDb } = require('./db');
const { hashSecret } = require('./auth');

const [username, password] = process.argv.slice(2);
if (!username || !password || password.length < 8) {
  console.error('Uso: npm run reset-admin -- <usuario> <nueva-contraseña (mín. 8 caracteres)>');
  process.exit(1);
}

const db = openDb(config.dbFile);
const existing = db.prepare('SELECT id FROM admins WHERE username = ?').get(username);
if (existing) {
  db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(hashSecret(password), existing.id);
  db.prepare('DELETE FROM sessions WHERE admin_id = ?').run(existing.id);
  console.log(`Contraseña de "${username}" actualizada.`);
} else {
  db.prepare('INSERT INTO admins (username, password_hash, created_at) VALUES (?, ?, ?)').run(
    username,
    hashSecret(password),
    new Date().toISOString()
  );
  console.log(`Administrador "${username}" creado.`);
}
db.close();
