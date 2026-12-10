'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { openDb, MIGRATIONS, INITIAL_BUILDINGS, INITIAL_STAFF } = require('../src/db');
const { ensureAdmin, INITIAL_ADMIN_HASH, hashSecret, verifySecret } = require('../src/auth');
const { nameMatches, normalizeDni } = require('../src/validate');
const { createApp } = require('../src/app');
const t = require('../src/time');

const TZ = 'America/Argentina/Buenos_Aires';
const config = { timezone: TZ, appName: 'Test', maxShiftHours: 16, trustProxy: false };

let db;
let server;
let base;
let cookie = '';
let edificio; // edificio que se usa por defecto al fichar la entrada

async function call(method, path, body, { auth = true } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(auth && cookie ? { Cookie: cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data, headers: res.headers };
}

function fichar(name, dni, type, buildingId = edificio.id) {
  const body = { name, dni, type };
  if (type === 'entrada' && buildingId != null) body.building_id = buildingId;
  return call('POST', '/api/fichar', body, { auth: false });
}

function buildingId(name) {
  return db.prepare('SELECT id FROM buildings WHERE name = ?').get(name).id;
}

function activeBuildingCount() {
  return db.prepare('SELECT COUNT(*) AS n FROM buildings WHERE active = 1').get().n;
}

const TOTAL_BUILDINGS = INITIAL_BUILDINGS.length + 1; // + '529 n° 2151' (migración 5)

/** Mueve hacia atrás la entrada del registro abierto de un empleado. */
function backdateOpen(employeeId, hours) {
  const iso = new Date(Date.now() - hours * 3600 * 1000).toISOString();
  db.prepare('UPDATE records SET entry_at = ? WHERE employee_id = ? AND exit_at IS NULL').run(iso, employeeId);
}

before(async () => {
  db = openDb(':memory:');
  db.prepare('UPDATE admins SET password_hash = ? WHERE username = ?').run(hashSecret('clave-segura'), 'admin');
  edificio = db.prepare('SELECT id, name FROM buildings WHERE name = ?').get('43 n° 470');
  const app = createApp({ db, config });
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  db.close();
});

test('utilidades de zona horaria', () => {
  const d = t.parseLocalInput('2026-03-10T08:30', TZ);
  assert.equal(d.toISOString(), '2026-03-10T11:30:00.000Z');
  assert.equal(t.localInput(d, TZ), '2026-03-10T08:30');
  assert.equal(t.startOfLocalDay('2026-03-10', TZ).toISOString(), '2026-03-10T03:00:00.000Z');
  assert.equal(t.parseLocalInput('2026-02-30T08:00', TZ), null);
  assert.equal(t.parseLocalInput('2026-02-10T25:00', TZ), null);
  assert.equal(t.formatMinutes(455), '7:35');
});

test('coincidencia de nombre tolerante y DNI', () => {
  assert.ok(nameMatches('maria perez', 'María Pérez'));
  assert.ok(nameMatches('  PÉREZ   María ', 'María Pérez'), 'no importa el orden ni los espacios');
  assert.ok(nameMatches('Maria Perez', 'María José Pérez'), 'puede omitir el segundo nombre');
  assert.ok(nameMatches('Muñoz Ana', 'Ana Muñoz'));
  assert.ok(!nameMatches('Maria', 'María Pérez'), 'exige nombre y apellido');
  assert.ok(!nameMatches('Maria Gomez', 'María Pérez'));
  assert.ok(!nameMatches('', 'María Pérez'));
  assert.equal(normalizeDni('30.123.456'), '30123456');
  assert.equal(normalizeDni('30 123 456'), '30123456');
  assert.equal(normalizeDni('ABC123'), null);
  assert.equal(normalizeDni('123'), null);
});

test('una base nueva tiene el usuario admin con la contraseña inicial', () => {
  const fresh = openDb(':memory:');
  const admins = fresh.prepare('SELECT username, password_hash FROM admins').all();
  assert.deepEqual(admins, [{ username: 'admin', password_hash: INITIAL_ADMIN_HASH }]);
  assert.equal(ensureAdmin(fresh), false, 'no lo duplica');
  fresh.close();
});

test('la migración desde la versión con PIN conserva los datos y restablece el admin', () => {
  const fs = require('node:fs');
  const file = require('node:path').join(require('node:os').tmpdir(), `asis-mig-${process.pid}.db`);
  fs.rmSync(file, { force: true });
  const old = new Database(file);
  old.exec(MIGRATIONS[0]);
  old.pragma('user_version = 1');
  const now = new Date().toISOString();
  old.prepare('INSERT INTO employees (name, document, pin_hash, active, created_at) VALUES (?, ?, ?, 1, ?)').run('Ana Muñoz', '25111222', 'x', now);
  old.prepare('INSERT INTO records (employee_id, entry_at, created_at, updated_at) VALUES (1, ?, ?, ?)').run(now, now, now);
  old.prepare('INSERT INTO admins (username, password_hash, created_at) VALUES (?, ?, ?)').run('otro-usuario', hashSecret('desconocida'), now);
  old.prepare("INSERT INTO sessions (token_hash, admin_id, expires_at) VALUES ('t', 1, ?)").run(now);
  old.close();

  const migrated = openDb(file);
  try {
    const cols = migrated.prepare('PRAGMA table_info(employees)').all().map((c) => c.name);
    assert.ok(!cols.includes('pin_hash'), 'se elimina la columna del PIN');
    assert.equal(migrated.prepare('SELECT name, document FROM employees').get().document, '25111222');
    assert.equal(migrated.prepare('SELECT COUNT(*) AS n FROM records').get().n, 1, 'conserva los registros');
    const admin = migrated.prepare("SELECT password_hash FROM admins WHERE username = 'admin'").get();
    assert.ok(admin, 'existe el usuario admin aunque antes se llamara distinto');
    assert.equal(admin.password_hash, INITIAL_ADMIN_HASH);
    assert.ok(!verifySecret('desconocida', admin.password_hash));
    assert.equal(migrated.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0, 'cierra las sesiones');
    assert.equal(migrated.prepare('SELECT COUNT(*) AS n FROM buildings WHERE active = 1').get().n, TOTAL_BUILDINGS);
    assert.equal(migrated.prepare('SELECT COUNT(*) AS n FROM employees').get().n, 1 + INITIAL_STAFF.length, 'agrega al personal');
    assert.equal(migrated.prepare('SELECT building_id FROM records').get().building_id, null, 'los registros viejos quedan sin edificio');
  } finally {
    migrated.close();
    for (const ext of ['', '-wal', '-shm']) fs.rmSync(file + ext, { force: true });
  }
});

test('la migración de asignaciones conserva los datos y no duplica al personal ya cargado', () => {
  const fs = require('node:fs');
  const file = require('node:path').join(require('node:os').tmpdir(), `asis-mig5-${process.pid}.db`);
  fs.rmSync(file, { force: true });
  // Base tal como quedó en la versión 4 (con edificios, sin asignaciones).
  const old = new Database(file);
  old.exec(MIGRATIONS[0]);
  for (const step of MIGRATIONS.slice(1, 4)) step(old);
  old.pragma('user_version = 4');
  const now = new Date().toISOString();
  const dani = old.prepare('INSERT INTO employees (name, document, active, created_at) VALUES (?, ?, 1, ?)').run('daniel percada', '33444555', now).lastInsertRowid;
  old.prepare('INSERT INTO employees (name, document, active, created_at) VALUES (?, ?, 1, ?)').run('Otra Persona', '22111000', now);
  const b43 = old.prepare("SELECT id FROM buildings WHERE name = '43 n° 470'").get().id;
  old.prepare('INSERT INTO records (employee_id, building_id, entry_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(dani, b43, now, now, now);
  old.prepare("UPDATE admins SET password_hash = ? WHERE username = 'admin'").run(hashSecret('una-que-nadie-recuerda'));
  old.prepare("INSERT INTO sessions (token_hash, admin_id, expires_at) VALUES ('t', 1, ?)").run(now);
  old.close();

  const migrated = openDb(file);
  try {
    assert.equal(migrated.pragma('user_version', { simple: true }), MIGRATIONS.length);
    assert.equal(migrated.pragma('foreign_keys', { simple: true }), 1, 'vuelve a activar las claves foráneas');
    const admin = migrated.prepare("SELECT password_hash FROM admins WHERE username = 'admin'").get();
    assert.equal(admin.password_hash, INITIAL_ADMIN_HASH, 'restablece la contraseña del admin a la inicial');
    assert.equal(migrated.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0, 'cierra las sesiones');
    const daniels = migrated.prepare("SELECT id, document FROM employees WHERE name LIKE '%percada%'").all();
    assert.deepEqual(daniels, [{ id: dani, document: '33444555' }], 'usa la ficha existente, con su DNI');
    assert.equal(migrated.prepare('SELECT COUNT(*) AS n FROM employees').get().n, 2 + INITIAL_STAFF.length - 1);
    const daniBuildings = migrated
      .prepare('SELECT b.name FROM employee_buildings eb JOIN buildings b ON b.id = eb.building_id WHERE eb.employee_id = ?')
      .all(dani)
      .map((b) => b.name)
      .sort();
    assert.deepEqual(daniBuildings, ['38 y 122', '43 n° 470', '529 n° 2151', '56 n° 555']);
    assert.equal(migrated.prepare('SELECT COUNT(*) AS n FROM records WHERE employee_id = ?').get(dani).n, 1, 'conserva los registros');

    // El DNI pasa a ser opcional (varios sin DNI) pero sigue siendo único.
    const add = migrated.prepare('INSERT INTO employees (name, document, active, created_at) VALUES (?, ?, 1, ?)');
    add.run('Sin DNI Uno', null, now);
    add.run('Sin DNI Dos', null, now);
    assert.throws(() => add.run('Repetido', '33444555', now), /UNIQUE/);
    // Las claves foráneas siguen funcionando después de reconstruir la tabla.
    assert.throws(() => migrated.prepare('DELETE FROM employees WHERE id = ?').run(dani), /FOREIGN KEY/);
    assert.throws(
      () => migrated.prepare('INSERT INTO records (employee_id, entry_at, created_at, updated_at) VALUES (999, ?, ?, ?)').run(now, now, now),
      /FOREIGN KEY/
    );
    const otra = migrated.prepare("SELECT id FROM employees WHERE name = 'Otra Persona'").get().id;
    migrated.prepare('INSERT INTO employee_buildings (employee_id, building_id) VALUES (?, ?)').run(otra, b43);
    migrated.prepare('DELETE FROM employees WHERE id = ?').run(otra);
    assert.equal(migrated.prepare('SELECT COUNT(*) AS n FROM employee_buildings WHERE employee_id = ?').get(otra).n, 0, 'al borrar se borran sus asignaciones');
  } finally {
    migrated.close();
    for (const ext of ['', '-wal', '-shm']) fs.rmSync(file + ext, { force: true });
  }
});

test('el panel requiere iniciar sesión', async () => {
  assert.equal((await call('GET', '/api/admin/me')).status, 401);
  assert.equal((await call('POST', '/api/admin/login', { username: 'admin', password: 'mala' })).status, 401);
  const capital = await call('POST', '/api/admin/login', { username: ' Admin ', password: 'clave-segura' });
  assert.equal(capital.status, 200, 'el usuario no distingue mayúsculas (teclado del celular)');
  const ok = await call('POST', '/api/admin/login', { username: 'admin', password: 'clave-segura' });
  assert.equal(ok.status, 200);
  const setCookie = ok.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  cookie = setCookie.split(';')[0];
  const me = await call('GET', '/api/admin/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.username, 'admin');
  assert.equal(me.data.storage_warning, false);
});

let maria;
let juan;

test('alta de empleados con validaciones', async () => {
  const r1 = await call('POST', '/api/admin/employees', { name: 'María Pérez', document: '30.123.456' });
  assert.equal(r1.status, 201);
  assert.equal(r1.data.document, '30123456');
  maria = r1.data;

  const dup = await call('POST', '/api/admin/employees', { name: 'Otra Persona', document: '30123456' });
  assert.equal(dup.status, 409, 'no permite DNI repetido');

  const badDni = await call('POST', '/api/admin/employees', { name: 'Juan Gómez', document: 'ABC' });
  assert.equal(badDni.status, 400);

  const r2 = await call('POST', '/api/admin/employees', { name: 'Juan Gómez', document: '28999888' });
  assert.equal(r2.status, 201);
  juan = r2.data;

  const list = await call('GET', '/api/admin/employees');
  assert.deepEqual(
    list.data.filter((e) => e.document).map((e) => e.name),
    ['Juan Gómez', 'María Pérez']
  );
});

test('fichaje de entrada y salida con nombre y DNI', async () => {
  const e1 = await fichar('maria perez', '30123456', 'entrada');
  assert.equal(e1.status, 200);
  assert.equal(e1.data.employee, 'María Pérez');
  assert.equal(e1.data.record.status, 'abierto');

  const dup = await fichar('María Pérez', '30123456', 'entrada');
  assert.equal(dup.status, 409, 'no permite dos entradas seguidas');

  const tooSoon = await fichar('María Pérez', '30123456', 'salida');
  assert.equal(tooSoon.status, 409, 'no permite una salida accidental inmediata');

  backdateOpen(maria.id, 2);
  const s1 = await fichar('PEREZ MARIA', '30.123.456', 'salida');
  assert.equal(s1.status, 200);
  assert.equal(s1.data.record.status, 'completo');
  assert.ok(Math.abs(s1.data.record.minutes - 120) <= 1);

  const noOpen = await fichar('María Pérez', '30123456', 'salida');
  assert.equal(noOpen.status, 409, 'no permite salida sin entrada');

  const mine = await call('POST', '/api/mis-registros', { name: 'María Pérez', dni: '30123456' }, { auth: false });
  assert.equal(mine.status, 200);
  assert.equal(mine.data.records.length, 1);
  assert.equal(mine.data.working, false);
});

test('guarda la ubicación si el navegador la envía', async () => {
  const res = await call(
    'POST',
    '/api/fichar',
    { name: 'Juan Gómez', dni: '28999888', type: 'entrada', building_id: edificio.id, location: { lat: -34.6037, lng: -58.3816, accuracy: 15 } },
    { auth: false }
  );
  assert.equal(res.status, 200);
  assert.equal(res.data.record.entry_location.lat, -34.6037);
  assert.match(res.data.record.entry_location.url, /google\.com\/maps/);
});

test('nombre o DNI incorrectos y bloqueo por intentos', async () => {
  const wrongName = await fichar('Juan Gómez', '30123456', 'entrada');
  assert.equal(wrongName.status, 401, 'el DNI de otra persona no sirve');
  const onlyName = await fichar('María', '30123456', 'entrada');
  assert.equal(onlyName.status, 401, 'exige nombre y apellido');
  const unknown = await fichar('Nadie Conocido', '11111111', 'entrada');
  assert.equal(unknown.status, 401);
  const missing = await fichar('María Pérez', '', 'entrada');
  assert.equal(missing.status, 400);
  for (let i = 0; i < 3; i++) await fichar('Otro Nombre', '30123456', 'entrada');
  const blocked = await fichar('María Pérez', '30123456', 'entrada');
  assert.equal(blocked.status, 429, 'bloquea luego de 5 intentos fallidos');
});

test('un empleado desactivado no puede fichar', async () => {
  const off = await call('POST', '/api/admin/employees', { name: 'Ana Baja', document: '22333444' });
  await call('PATCH', `/api/admin/employees/${off.data.id}`, { active: false });
  const res = await fichar('Ana Baja', '22333444', 'entrada');
  assert.equal(res.status, 403);
  const del = await call('DELETE', `/api/admin/employees/${off.data.id}`);
  assert.equal(del.status, 200, 'se puede eliminar si no tiene registros');
});

test('la pantalla de fichaje lista los edificios activos ordenados', async () => {
  const res = await call('GET', '/api/edificios', null, { auth: false });
  assert.equal(res.status, 200);
  assert.equal(res.data.length, TOTAL_BUILDINGS);
  assert.deepEqual(
    res.data.slice(0, 4).map((b) => b.name),
    ['3 n° 737', '6 n° 616', '13 n° 244', '18 n° 390'],
    'ordena teniendo en cuenta los números'
  );
  assert.deepEqual(Object.keys(res.data[0]).sort(), ['id', 'name']);
});

test('la entrada pide el edificio y queda guardado en el registro', async () => {
  const laura = await call('POST', '/api/admin/employees', { name: 'Laura Díaz', document: '27555666' });
  const otro = buildingId('38 y 122');

  const sinEdificio = await fichar('Laura Díaz', '27555666', 'entrada', null);
  assert.equal(sinEdificio.status, 400);
  assert.match(sinEdificio.data.error, /Elegí el edificio/);

  const inexistente = await fichar('Laura Díaz', '27555666', 'entrada', 99999);
  assert.equal(inexistente.status, 400);

  const ok = await fichar('Laura Díaz', '27555666', 'entrada', otro);
  assert.equal(ok.status, 200);
  assert.equal(ok.data.record.building_id, otro);
  assert.equal(ok.data.record.building_name, '38 y 122');

  const dup = await fichar('Laura Díaz', '27555666', 'entrada', otro);
  assert.equal(dup.status, 409);
  assert.match(dup.data.error, /en 38 y 122/, 'avisa en qué edificio está la entrada abierta');

  backdateOpen(laura.data.id, 3);
  const salida = await fichar('Laura Díaz', '27555666', 'salida');
  assert.equal(salida.status, 200, 'la salida no pide edificio');
  assert.equal(salida.data.record.building_name, '38 y 122');

  const mine = await call('POST', '/api/mis-registros', { name: 'Laura Díaz', dni: '27555666' }, { auth: false });
  assert.equal(mine.data.records[0].building_name, '38 y 122');
});

test('administración de edificios', async () => {
  const add = await call('POST', '/api/admin/buildings', { name: '  Torre   Norte ' });
  assert.equal(add.status, 201);
  assert.equal(add.data.name, 'Torre Norte');
  assert.equal(add.data.active, true);

  assert.equal((await call('POST', '/api/admin/buildings', { name: 'torre norte' })).status, 409, 'no repite nombres');
  assert.equal((await call('POST', '/api/admin/buildings', { name: '   ' })).status, 400);

  const renamed = await call('PATCH', `/api/admin/buildings/${add.data.id}`, { name: 'Torre Sur' });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.name, 'Torre Sur');
  assert.equal((await call('PATCH', `/api/admin/buildings/${add.data.id}`, { name: '38 Y 122' })).status, 409);

  const off = await call('PATCH', `/api/admin/buildings/${add.data.id}`, { active: false });
  assert.equal(off.data.active, false);
  const publicList = await call('GET', '/api/edificios', null, { auth: false });
  assert.ok(!publicList.data.some((b) => b.id === add.data.id), 'un edificio inactivo no se ofrece');
  const res = await fichar('Juan Gómez', '28999888', 'entrada', add.data.id);
  assert.equal(res.status, 400);
  assert.match(res.data.error, /ya no está disponible/);

  const list = await call('GET', '/api/admin/buildings');
  assert.equal(list.data.at(-1).name, 'Torre Sur', 'los inactivos van al final');
  assert.equal(list.data.find((b) => b.name === '38 y 122').record_count, 1);

  assert.equal((await call('DELETE', `/api/admin/buildings/${add.data.id}`)).status, 200, 'se borra si no tiene registros');
  assert.equal((await call('DELETE', `/api/admin/buildings/${buildingId('38 y 122')}`)).status, 409, 'con historial solo se desactiva');
  assert.equal((await call('DELETE', '/api/admin/buildings/99999')).status, 404);
});

test('una entrada olvidada no bloquea la siguiente y aparece como "sin salida"', async () => {
  // Juan tiene una entrada abierta; la llevamos 20 h atrás (más que la jornada máxima)
  backdateOpen(juan.id, 20);
  const res = await fichar('Juan Gomez', '28999888', 'entrada');
  assert.equal(res.status, 200);

  const today = await call('GET', '/api/admin/today');
  assert.equal(today.status, 200);
  assert.equal(today.data.incomplete.length, 1);
  assert.equal(today.data.incomplete[0].employee_name, 'Juan Gómez');
  const juanHoy = today.data.employees.find((e) => e.id === juan.id);
  assert.equal(juanHoy.status, 'adentro');
});

test('"Hoy" muestra quién está en cada edificio', async () => {
  const today = await call('GET', '/api/admin/today');
  assert.equal(today.status, 200);
  assert.equal(today.data.employees.find((e) => e.id === juan.id).building, '43 n° 470');
  assert.equal(today.data.employees.find((e) => e.name === 'Laura Díaz').building, '38 y 122');

  const b43 = today.data.buildings.find((b) => b.name === '43 n° 470');
  assert.deepEqual(b43.working.map((w) => w.name), ['Juan Gómez']);
  assert.match(b43.working[0].since, /^\d{2}:\d{2}$/);
  const b38 = today.data.buildings.find((b) => b.name === '38 y 122');
  assert.deepEqual(b38.working, []);
  assert.deepEqual(b38.left, ['Laura Díaz']);
  assert.ok(Math.abs(b38.minutes - 180) <= 1);
  const idle = today.data.buildings.find((b) => b.name === '3 n° 737');
  assert.deepEqual([idle.working, idle.left, idle.minutes], [[], [], 0]);
  assert.equal(today.data.buildings.length, activeBuildingCount(), 'lista todos los edificios activos');
  assert.deepEqual(b43.assigned, ['Daniel Percada'], 'muestra el responsable asignado');
  assert.equal(today.data.incomplete[0].building_name, '43 n° 470');
});

test('correcciones manuales y reportes', async () => {
  const add = await call('POST', '/api/admin/records', {
    employee_id: maria.id,
    entry: '2026-03-02T08:00',
    exit: '2026-03-02T15:30',
    note: 'Cargado por el encargado',
  });
  assert.equal(add.status, 201);
  assert.equal(add.data.minutes, 450);
  assert.equal(add.data.manual, true);

  const overlap = await call('POST', '/api/admin/records', { employee_id: maria.id, entry: '2026-03-02T15:00', exit: '2026-03-02T18:00' });
  assert.equal(overlap.status, 409);

  const badOrder = await call('POST', '/api/admin/records', { employee_id: maria.id, entry: '2026-03-03T10:00', exit: '2026-03-03T09:00' });
  assert.equal(badOrder.status, 400);

  const second = await call('POST', '/api/admin/records', { employee_id: maria.id, entry: '2026-03-03T22:00', exit: '2026-03-04T06:00' });
  assert.equal(second.status, 201);
  assert.equal(second.data.date, '2026-03-03', 'un turno nocturno cuenta para el día de entrada');
  assert.equal(second.data.exit_date_display, '04/03/2026');

  const edit = await call('PATCH', `/api/admin/records/${second.data.id}`, { entry: '2026-03-03T22:00', exit: '2026-03-04T05:00' });
  assert.equal(edit.status, 200);
  assert.equal(edit.data.minutes, 420);

  const rep = await call('GET', `/api/admin/report?from=2026-03-01&to=2026-03-31&employee_id=${maria.id}`);
  assert.equal(rep.status, 200);
  assert.equal(rep.data.records.length, 2);
  assert.equal(rep.data.summary.length, 1);
  assert.equal(rep.data.summary[0].days, 2);
  assert.equal(rep.data.summary[0].minutes, 870);
  assert.equal(rep.data.summary[0].avg_per_day, '7:15');
  assert.equal(rep.data.totals.hours, '14:30');

  const csv = await call('GET', `/api/admin/report.csv?from=2026-03-01&to=2026-03-31&type=resumen`);
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-disposition'), /asistencia-resumen-2026-03-01_a_2026-03-31\.csv/);
  assert.match(csv.data, /María Pérez;30123456;2;2;14:30;14,50/);

  const detalle = await call('GET', `/api/admin/report.csv?from=2026-03-01&to=2026-03-31&type=detalle`);
  assert.match(detalle.data, /02\/03\/2026;María Pérez;30123456;;08:00;15:30;7:30;7,50;Completo;Sí;Cargado por el encargado/);

  const badRange = await call('GET', '/api/admin/report?from=2026-03-31&to=2026-03-01');
  assert.equal(badRange.status, 400);

  const del = await call('DELETE', `/api/admin/records/${second.data.id}`);
  assert.equal(del.status, 200);
});

test('reportes y correcciones por edificio', async () => {
  const b38 = buildingId('38 y 122');
  const r1 = await call('POST', '/api/admin/records', { employee_id: maria.id, building_id: edificio.id, entry: '2026-04-06T08:00', exit: '2026-04-06T12:00' });
  assert.equal(r1.status, 201);
  assert.equal(r1.data.building_name, '43 n° 470');
  const r2 = await call('POST', '/api/admin/records', { employee_id: maria.id, building_id: b38, entry: '2026-04-07T08:00', exit: '2026-04-07T11:00' });
  assert.equal(r2.status, 201);
  const r3 = await call('POST', '/api/admin/records', { employee_id: juan.id, entry: '2026-04-07T13:00', exit: '2026-04-07T15:00' });
  assert.equal(r3.status, 201);
  assert.equal(r3.data.building_id, null, 'en una carga manual el edificio es opcional');
  const bad = await call('POST', '/api/admin/records', { employee_id: juan.id, building_id: 99999, entry: '2026-04-08T13:00', exit: '2026-04-08T15:00' });
  assert.equal(bad.status, 400);

  const rep = await call('GET', '/api/admin/report?from=2026-04-01&to=2026-04-30');
  assert.deepEqual(
    rep.data.by_building.map((b) => [b.building_name, b.employees, b.days, b.records, b.hours]),
    [
      ['38 y 122', 1, 1, 1, '3:00'],
      ['43 n° 470', 1, 1, 1, '4:00'],
      ['Sin edificio', 1, 1, 1, '2:00'],
    ]
  );
  assert.equal(rep.data.records.find((r) => r.id === r2.data.id).building_name, '38 y 122');

  const filtered = await call('GET', `/api/admin/report?from=2026-04-01&to=2026-04-30&building_id=${edificio.id}`);
  assert.deepEqual(filtered.data.records.map((r) => r.id), [r1.data.id]);
  assert.equal(filtered.data.totals.hours, '4:00');

  const csv = await call('GET', '/api/admin/report.csv?from=2026-04-01&to=2026-04-30&type=edificios');
  assert.match(csv.headers.get('content-disposition'), /asistencia-edificios-2026-04-01_a_2026-04-30\.csv/);
  assert.match(csv.data, /Edificio;Empleados;Días;Registros;Horas \(h:mm\);Horas \(decimal\);Sin salida/);
  assert.match(csv.data, /38 y 122;1;1;1;3:00;3,00;0/);
  assert.match(csv.data, /TOTAL;2;;3;9:00;9,00;0/);
  const detalle = await call('GET', '/api/admin/report.csv?from=2026-04-01&to=2026-04-30&type=detalle');
  assert.match(detalle.data, /06\/04\/2026;María Pérez;30123456;43 n° 470;08:00;12:00/);

  const set = await call('PATCH', `/api/admin/records/${r3.data.id}`, { entry: '2026-04-07T13:00', exit: '2026-04-07T15:00', building_id: b38 });
  assert.equal(set.data.building_name, '38 y 122', 'se puede corregir el edificio');
  const keep = await call('PATCH', `/api/admin/records/${r3.data.id}`, { entry: '2026-04-07T13:00', exit: '2026-04-07T16:00' });
  assert.equal(keep.data.building_name, '38 y 122', 'si no se manda, se conserva');
  const clear = await call('PATCH', `/api/admin/records/${r3.data.id}`, { entry: '2026-04-07T13:00', exit: '2026-04-07T16:00', building_id: null });
  assert.equal(clear.data.building_id, null);
});

test('el personal precargado tiene sus edificios y ya aparece para fichar', async () => {
  const list = (await call('GET', '/api/admin/employees')).data;
  const dani = list.find((e) => e.name === 'Daniel Percada');
  assert.equal(dani.document, null, 'el DNI es opcional');
  assert.deepEqual(dani.buildings.map((b) => b.name), ['38 y 122', '43 n° 470', '56 n° 555', '529 n° 2151']);
  assert.equal(list.find((e) => e.name === 'Romina Bellomo').buildings.length, 6);
  assert.deepEqual(list.find((e) => e.name === 'Milagros Salguero').buildings, []);

  const publicList = (await call('GET', '/api/empleados', null, { auth: false })).data;
  for (const [name] of INITIAL_STAFF) assert.ok(publicList.some((e) => e.name === name), `${name} aparece aunque no tenga DNI`);
  const mine = publicList.find((e) => e.id === dani.id);
  assert.deepEqual(mine.building_ids.sort(), dani.buildings.map((b) => b.id).sort());
  assert.deepEqual(Object.keys(publicList[0]).sort(), ['building_ids', 'id', 'name'], 'no expone el DNI');

  const b529 = (await call('GET', '/api/admin/buildings')).data.find((b) => b.name === '529 n° 2151');
  assert.deepEqual(b529.employees.map((e) => e.name), ['Daniel Percada'], 'el edificio muestra a su responsable');
});

test('fichar eligiendo el nombre de la lista, sin DNI', async () => {
  const dani = (await call('GET', '/api/admin/employees')).data.find((e) => e.name === 'Daniel Percada');
  const byId = (body) => call('POST', '/api/fichar', { employee_id: dani.id, ...body }, { auth: false });

  const sinEdificio = await byId({ type: 'entrada' });
  assert.equal(sinEdificio.status, 400, 'la entrada sigue pidiendo el edificio');
  const ok = await byId({ type: 'entrada', building_id: buildingId('529 n° 2151') });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.employee, 'Daniel Percada');
  assert.equal(ok.data.record.building_name, '529 n° 2151');

  backdateOpen(dani.id, 1);
  const out = await byId({ type: 'salida' });
  assert.equal(out.status, 200);
  const history = await call('POST', '/api/mis-registros', { employee_id: dani.id }, { auth: false });
  assert.equal(history.data.records[0].building_name, '529 n° 2151');

  const missing = await call('POST', '/api/fichar', { type: 'entrada', building_id: edificio.id }, { auth: false });
  assert.equal(missing.status, 400);
  assert.match(missing.data.error, /Elegí tu nombre/);
  const unknown = await call('POST', '/api/fichar', { employee_id: 99999, type: 'entrada', building_id: edificio.id }, { auth: false });
  assert.equal(unknown.status, 400);

  const off = await call('POST', '/api/admin/employees', { name: 'Beto Inactivo' });
  await call('PATCH', `/api/admin/employees/${off.data.id}`, { active: false });
  const publicList = (await call('GET', '/api/empleados', null, { auth: false })).data;
  assert.ok(!publicList.some((e) => e.id === off.data.id), 'los inactivos no aparecen en la lista');
  const blocked = await call('POST', '/api/fichar', { employee_id: off.data.id, type: 'entrada', building_id: edificio.id }, { auth: false });
  assert.equal(blocked.status, 403, 'un empleado desactivado no puede fichar');
});

test('alta de empleados con edificios asignados y DNI opcional', async () => {
  const [a, b] = [buildingId('3 n° 737'), buildingId('6 n° 616')];
  const add = await call('POST', '/api/admin/employees', { name: 'Carla Ruiz', building_ids: [b, a, a] });
  assert.equal(add.status, 201);
  assert.equal(add.data.document, null, 'se puede dar de alta sin DNI');
  assert.deepEqual(add.data.buildings.map((x) => x.name), ['3 n° 737', '6 n° 616']);

  assert.equal((await call('POST', '/api/admin/employees', { name: 'Otro', building_ids: [99999] })).status, 400);
  assert.equal((await call('POST', '/api/admin/employees', { name: 'Otro', building_ids: 'x' })).status, 400);

  const keep = await call('PATCH', `/api/admin/employees/${add.data.id}`, { name: 'Carla Ruiz Paz' });
  assert.equal(keep.data.buildings.length, 2, 'si no se mandan, se conservan los edificios');
  const change = await call('PATCH', `/api/admin/employees/${add.data.id}`, { building_ids: [a] });
  assert.deepEqual(change.data.buildings.map((x) => x.name), ['3 n° 737']);
  const dup = await call('PATCH', `/api/admin/employees/${add.data.id}`, { document: '30123456' });
  assert.equal(dup.status, 409, 'el DNI sigue siendo único');
  const withDni = await call('PATCH', `/api/admin/employees/${add.data.id}`, { document: '24555666' });
  assert.equal(withDni.data.document, '24555666');
  const cleared = await call('PATCH', `/api/admin/employees/${add.data.id}`, { document: '' });
  assert.equal(cleared.data.document, null);

  assert.equal((await call('DELETE', `/api/admin/employees/${add.data.id}`)).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM employee_buildings WHERE employee_id = ?').get(add.data.id).n, 0);
});

test('si no hay edificios activos, la entrada no lo pide', async () => {
  const active = db.prepare('SELECT id FROM buildings WHERE active = 1').all().map((b) => b.id);
  db.prepare('UPDATE buildings SET active = 0').run();
  try {
    assert.deepEqual((await call('GET', '/api/edificios', null, { auth: false })).data, []);
    await call('POST', '/api/admin/employees', { name: 'Pedro Ruiz', document: '26444555' });
    const res = await fichar('Pedro Ruiz', '26444555', 'entrada', null);
    assert.equal(res.status, 200);
    assert.equal(res.data.record.building_name, null);
  } finally {
    const reactivate = db.prepare('UPDATE buildings SET active = 1 WHERE id = ?');
    for (const id of active) reactivate.run(id);
  }
});

test('no se elimina un empleado con historial', async () => {
  const res = await call('DELETE', `/api/admin/employees/${maria.id}`);
  assert.equal(res.status, 409);
});

test('cambio de contraseña y cierre de sesión', async () => {
  const bad = await call('POST', '/api/admin/password', { current: 'mala', next: 'nueva-clave-123' });
  assert.equal(bad.status, 400);
  const ok = await call('POST', '/api/admin/password', { current: 'clave-segura', next: 'nueva-clave-123' });
  assert.equal(ok.status, 200);
  cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.equal((await call('GET', '/api/admin/me')).status, 200);
  await call('POST', '/api/admin/logout');
  assert.equal((await call('GET', '/api/admin/me')).status, 401);
});

test('sirve las páginas con cabeceras de seguridad', async () => {
  const home = await fetch(base + '/');
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-security-policy'), /default-src 'self'/);
  const admin = await fetch(base + '/admin');
  assert.equal(admin.status, 200);
  assert.match(await admin.text(), /Administración/);
  const missing = await fetch(base + '/api/no-existe');
  assert.equal(missing.status, 404);
});
