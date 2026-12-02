'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { ensureAdmin } = require('../src/auth');
const { createApp } = require('../src/app');
const t = require('../src/time');

const TZ = 'America/Argentina/Buenos_Aires';
const config = { timezone: TZ, appName: 'Test', maxShiftHours: 16, trustProxy: false };

let db;
let server;
let base;
let cookie = '';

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

function fichar(document, pin, type) {
  return call('POST', '/api/fichar', { document, pin, type }, { auth: false });
}

/** Mueve hacia atrás la entrada del registro abierto de un empleado. */
function backdateOpen(employeeId, hours) {
  const iso = new Date(Date.now() - hours * 3600 * 1000).toISOString();
  db.prepare('UPDATE records SET entry_at = ? WHERE employee_id = ? AND exit_at IS NULL').run(iso, employeeId);
}

before(async () => {
  db = openDb(':memory:');
  ensureAdmin(db, { username: 'admin', password: 'clave-segura' });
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

test('el panel requiere iniciar sesión', async () => {
  assert.equal((await call('GET', '/api/admin/me')).status, 401);
  assert.equal((await call('POST', '/api/admin/login', { username: 'admin', password: 'mala' })).status, 401);
  const ok = await call('POST', '/api/admin/login', { username: 'admin', password: 'clave-segura' });
  assert.equal(ok.status, 200);
  const setCookie = ok.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  cookie = setCookie.split(';')[0];
  const me = await call('GET', '/api/admin/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.username, 'admin');
});

let maria;
let juan;

test('alta de empleados con validaciones', async () => {
  const r1 = await call('POST', '/api/admin/employees', { name: 'María Pérez', document: '30.123.456', pin: '1234' });
  assert.equal(r1.status, 201);
  assert.equal(r1.data.document, '30123456');
  maria = r1.data;

  const dup = await call('POST', '/api/admin/employees', { name: 'Otra', document: '30123456', pin: '9999' });
  assert.equal(dup.status, 409);

  const badPin = await call('POST', '/api/admin/employees', { name: 'Juan', document: '28999888', pin: '12' });
  assert.equal(badPin.status, 400);

  const r2 = await call('POST', '/api/admin/employees', { name: 'Juan Gómez', document: '28999888', pin: '4321' });
  assert.equal(r2.status, 201);
  juan = r2.data;

  const list = await call('GET', '/api/admin/employees');
  assert.deepEqual(
    list.data.map((e) => e.name),
    ['Juan Gómez', 'María Pérez']
  );
});

test('fichaje de entrada y salida', async () => {
  const e1 = await fichar('30123456', '1234', 'entrada');
  assert.equal(e1.status, 200);
  assert.equal(e1.data.employee, 'María Pérez');
  assert.equal(e1.data.record.status, 'abierto');

  const dup = await fichar('30123456', '1234', 'entrada');
  assert.equal(dup.status, 409, 'no permite dos entradas seguidas');

  const tooSoon = await fichar('30123456', '1234', 'salida');
  assert.equal(tooSoon.status, 409, 'no permite una salida accidental inmediata');

  backdateOpen(maria.id, 2);
  const s1 = await fichar('30.123.456', '1234', 'salida');
  assert.equal(s1.status, 200);
  assert.equal(s1.data.record.status, 'completo');
  assert.ok(Math.abs(s1.data.record.minutes - 120) <= 1);

  const noOpen = await fichar('30123456', '1234', 'salida');
  assert.equal(noOpen.status, 409, 'no permite salida sin entrada');

  const mine = await call('POST', '/api/mis-registros', { document: '30123456', pin: '1234' }, { auth: false });
  assert.equal(mine.status, 200);
  assert.equal(mine.data.records.length, 1);
  assert.equal(mine.data.working, false);
});

test('guarda la ubicación si el navegador la envía', async () => {
  const res = await call(
    'POST',
    '/api/fichar',
    { document: '28999888', pin: '4321', type: 'entrada', location: { lat: -34.6037, lng: -58.3816, accuracy: 15 } },
    { auth: false }
  );
  assert.equal(res.status, 200);
  assert.equal(res.data.record.entry_location.lat, -34.6037);
  assert.match(res.data.record.entry_location.url, /google\.com\/maps/);
});

test('PIN incorrecto y bloqueo por intentos', async () => {
  const bad = await fichar('30123456', '0000', 'entrada');
  assert.equal(bad.status, 401);
  const unknown = await fichar('11111111', '0000', 'entrada');
  assert.equal(unknown.status, 401);
  for (let i = 0; i < 4; i++) await fichar('30123456', '0000', 'entrada');
  const blocked = await fichar('30123456', '1234', 'entrada');
  assert.equal(blocked.status, 429, 'bloquea luego de 5 intentos fallidos');
});

test('un empleado desactivado no puede fichar', async () => {
  const off = await call('POST', '/api/admin/employees', { name: 'Ana Baja', document: '22333444', pin: '5555' });
  await call('PATCH', `/api/admin/employees/${off.data.id}`, { active: false });
  const res = await fichar('22333444', '5555', 'entrada');
  assert.equal(res.status, 403);
  const del = await call('DELETE', `/api/admin/employees/${off.data.id}`);
  assert.equal(del.status, 200, 'se puede eliminar si no tiene registros');
});

test('una entrada olvidada no bloquea la siguiente y aparece como "sin salida"', async () => {
  // Juan tiene una entrada abierta; la llevamos 20 h atrás (más que la jornada máxima)
  backdateOpen(juan.id, 20);
  const res = await fichar('28999888', '4321', 'entrada');
  assert.equal(res.status, 200);

  const today = await call('GET', '/api/admin/today');
  assert.equal(today.status, 200);
  assert.equal(today.data.incomplete.length, 1);
  assert.equal(today.data.incomplete[0].employee_name, 'Juan Gómez');
  const juanHoy = today.data.employees.find((e) => e.id === juan.id);
  assert.equal(juanHoy.status, 'adentro');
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
  assert.match(detalle.data, /02\/03\/2026;María Pérez;30123456;08:00;15:30;7:30;7,50;Completo;Sí;Cargado por el encargado/);

  const badRange = await call('GET', '/api/admin/report?from=2026-03-31&to=2026-03-01');
  assert.equal(badRange.status, 400);

  const del = await call('DELETE', `/api/admin/records/${second.data.id}`);
  assert.equal(del.status, 200);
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
