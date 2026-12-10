'use strict';
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { INITIAL_ADMIN_HASH, ADMIN_USERNAME } = require('./auth');
const { nameMatches } = require('./validate');

// Edificios que se cargan al crear la tabla. Después se editan desde el panel.
const INITIAL_BUILDINGS = [
  '43 n° 470',
  '38 y 122',
  '56 n° 555',
  '49 n° 1571',
  '46 n° 1482',
  '55 n° 1209',
  '48 n° 528',
  '3 n° 737',
  '53 y 23',
  '6 n° 616',
  '51 y 23',
  '21 n° 1064',
  '18 n° 489',
  '18 n° 390',
  '42 n° 1157',
  '33 y 16',
  '13 n° 244',
];

// Personal y edificios asignados a cada responsable. El DNI es opcional y lo carga
// el encargado desde el panel si lo quiere en los reportes.
const INITIAL_STAFF = [
  ['Daniel Percada', ['529 n° 2151', '43 n° 470', '38 y 122', '56 n° 555']],
  ['Nicolás Cruz', ['49 n° 1571', '46 n° 1482', '55 n° 1209']],
  ['Romina Bellomo', ['48 n° 528', '3 n° 737', '53 y 23', '6 n° 616', '51 y 23', '21 n° 1064']],
  ['Soledad Mercado', ['18 n° 489', '18 n° 390', '42 n° 1157', '33 y 16', '13 n° 244']],
  ['Milagros Salguero', []],
  ['Sofía Vicente', []],
];

const MIGRATIONS = [
  `
  CREATE TABLE employees (
    id          INTEGER PRIMARY KEY,
    name        TEXT    NOT NULL,
    document    TEXT    NOT NULL UNIQUE,
    pin_hash    TEXT    NOT NULL,
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT    NOT NULL
  );

  CREATE TABLE records (
    id              INTEGER PRIMARY KEY,
    employee_id     INTEGER NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
    entry_at        TEXT    NOT NULL,
    exit_at         TEXT,
    entry_lat       REAL,
    entry_lng       REAL,
    entry_accuracy  REAL,
    exit_lat        REAL,
    exit_lng        REAL,
    exit_accuracy   REAL,
    manual          INTEGER NOT NULL DEFAULT 0,
    note            TEXT,
    created_at      TEXT    NOT NULL,
    updated_at      TEXT    NOT NULL
  );
  CREATE INDEX idx_records_entry    ON records(entry_at);
  CREATE INDEX idx_records_employee ON records(employee_id, entry_at);

  CREATE TABLE admins (
    id             INTEGER PRIMARY KEY,
    username       TEXT NOT NULL UNIQUE,
    password_hash  TEXT NOT NULL,
    created_at     TEXT NOT NULL
  );

  CREATE TABLE sessions (
    token_hash  TEXT    PRIMARY KEY,
    admin_id    INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
    expires_at  TEXT    NOT NULL
  );
  `,

  // 2) Se ficha con nombre y apellido + DNI (sin PIN), y se restablece la
  //    contraseña del admin a la inicial (la anterior no se conocía).
  (db) => {
    db.exec('ALTER TABLE employees DROP COLUMN pin_hash');
    db.prepare('UPDATE admins SET password_hash = ?').run(INITIAL_ADMIN_HASH);
    db.exec('DELETE FROM sessions');
  },

  // 3) El acceso del admin ya no depende de variables de entorno: el usuario
  //    "admin" existe siempre con la contraseña inicial (luego se cambia en "Cuenta").
  (db) => {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO admins (username, password_hash, created_at) VALUES (?, ?, ?)
       ON CONFLICT(username) DO UPDATE SET password_hash = excluded.password_hash`
    ).run(ADMIN_USERNAME, INITIAL_ADMIN_HASH, now);
    db.exec('DELETE FROM sessions');
  },

  // 4) Edificios: al marcar la entrada, el empleado elige en cuál va a trabajar.
  //    Los registros anteriores quedan sin edificio.
  (db) => {
    db.exec(`
      CREATE TABLE buildings (
        id          INTEGER PRIMARY KEY,
        name        TEXT    NOT NULL UNIQUE COLLATE NOCASE,
        active      INTEGER NOT NULL DEFAULT 1,
        created_at  TEXT    NOT NULL
      );
      ALTER TABLE records ADD COLUMN building_id INTEGER REFERENCES buildings(id) ON DELETE RESTRICT;
      CREATE INDEX idx_records_building ON records(building_id, entry_at);
    `);
    const insert = db.prepare('INSERT INTO buildings (name, created_at) VALUES (?, ?)');
    const now = new Date().toISOString();
    for (const name of INITIAL_BUILDINGS) insert.run(name, now);
  },

  // 5) Edificios asignados a cada empleado, y el DNI pasa a ser opcional: para fichar
  //    alcanza con elegir el nombre de la lista.
  (db) => {
    // SQLite no permite quitar el NOT NULL de una columna: se reconstruye la tabla.
    db.exec(`
      CREATE TABLE employees_new (
        id          INTEGER PRIMARY KEY,
        name        TEXT    NOT NULL,
        document    TEXT    UNIQUE,
        active      INTEGER NOT NULL DEFAULT 1,
        created_at  TEXT    NOT NULL
      );
      INSERT INTO employees_new (id, name, document, active, created_at)
        SELECT id, name, document, active, created_at FROM employees;
      DROP TABLE employees;
      ALTER TABLE employees_new RENAME TO employees;

      CREATE TABLE employee_buildings (
        employee_id  INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        building_id  INTEGER NOT NULL REFERENCES buildings(id) ON DELETE CASCADE,
        PRIMARY KEY (employee_id, building_id)
      );
      CREATE INDEX idx_employee_buildings_building ON employee_buildings(building_id);
    `);

    const now = new Date().toISOString();
    db.prepare('INSERT OR IGNORE INTO buildings (name, created_at) VALUES (?, ?)').run('529 n° 2151', now);
    const findBuilding = db.prepare('SELECT id FROM buildings WHERE name = ?');
    const addEmployee = db.prepare('INSERT INTO employees (name, document, active, created_at) VALUES (?, NULL, 1, ?)');
    const assign = db.prepare('INSERT OR IGNORE INTO employee_buildings (employee_id, building_id) VALUES (?, ?)');
    const existing = db.prepare('SELECT id, name FROM employees').all();
    for (const [name, buildings] of INITIAL_STAFF) {
      // Si el encargado ya la cargó, se usa esa ficha (con su DNI) en lugar de duplicarla.
      const found = existing.find((e) => nameMatches(name, e.name) || nameMatches(e.name, name));
      const employeeId = found ? found.id : addEmployee.run(name, now).lastInsertRowid;
      for (const building of buildings) {
        const b = findBuilding.get(building);
        if (b) assign.run(employeeId, b.id);
      }
    }
  },

  // 6) Se restablece la contraseña del admin a una inicial nueva: no se podía entrar
  //    al panel. Se cambia desde la pestaña "Cuenta".
  (db) => {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO admins (username, password_hash, created_at) VALUES (?, ?, ?)
       ON CONFLICT(username) DO UPDATE SET password_hash = excluded.password_hash`
    ).run(ADMIN_USERNAME, INITIAL_ADMIN_HASH, now);
    db.exec('DELETE FROM sessions');
  },
];

function migrate(db) {
  const current = db.pragma('user_version', { simple: true });
  if (current >= MIGRATIONS.length) return;
  // Las claves foráneas se apagan durante las migraciones para poder reconstruir
  // tablas (es el procedimiento que indica SQLite); antes de confirmar cada paso se
  // verifica que no haya quedado ninguna referencia rota.
  db.pragma('foreign_keys = OFF');
  try {
    for (let v = current; v < MIGRATIONS.length; v++) {
      db.transaction(() => {
        const step = MIGRATIONS[v];
        if (typeof step === 'function') step(db);
        else db.exec(step);
        const broken = db.pragma('foreign_key_check');
        if (broken.length) throw new Error(`La migración ${v + 1} deja referencias rotas: ${JSON.stringify(broken)}`);
        db.pragma(`user_version = ${v + 1}`);
      })();
    }
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  if (file !== ':memory:') db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

module.exports = { openDb, MIGRATIONS, INITIAL_BUILDINGS, INITIAL_STAFF };
