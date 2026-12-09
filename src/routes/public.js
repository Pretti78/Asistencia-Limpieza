'use strict';
const express = require('express');
const { RateLimiter } = require('../auth');
const rec = require('../records');
const t = require('../time');
const { activeBuildings, assignments } = require('../buildings');
const { HttpError, normalizeDni, nameMatches, parseId, parseLocation } = require('../validate');

const WINDOW = 15 * 60 * 1000;
const MIN_SHIFT_MS = 60 * 1000; // evita una salida accidental justo después de la entrada

module.exports = function publicRoutes({ db, config }) {
  const router = express.Router();
  const perEmployee = new RateLimiter({ max: 5, windowMs: WINDOW });
  const perIp = new RateLimiter({ max: 30, windowMs: WINDOW });
  const opts = { tz: config.timezone, maxShiftHours: config.maxShiftHours };

  // El empleado elige su nombre de la lista (employee_id): no se pide DNI.
  function authenticate(req) {
    const employeeId = parseId(req.body?.employee_id);
    if (!employeeId) return authenticateByNameAndDni(req);
    const emp = db.prepare('SELECT * FROM employees WHERE id = ?').get(employeeId);
    if (!emp) throw new HttpError(400, 'No encontramos tu nombre. Recargá la página y elegilo de nuevo.');
    if (!emp.active) throw new HttpError(403, 'Tu usuario está desactivado. Consultá con el encargado.');
    return emp;
  }

  // Pantallas de versiones anteriores (por ejemplo, una tablet que no se recargó):
  // mandan el nombre escrito + DNI. Se siguen aceptando, con límite de intentos.
  function authenticateByNameAndDni(req) {
    const name = String(req.body?.name ?? '').trim();
    const dni = normalizeDni(req.body?.dni);
    if (!name || !dni) throw new HttpError(400, 'Elegí tu nombre de la lista.');
    const ipKey = req.ip;
    const empKey = `${req.ip}|${dni}`;
    if (perIp.blocked(ipKey) || perEmployee.blocked(empKey)) {
      throw new HttpError(429, 'Demasiados intentos fallidos. Esperá 15 minutos o pedile ayuda al encargado.');
    }
    const emp = db.prepare('SELECT * FROM employees WHERE document = ?').get(dni);
    if (!emp || !nameMatches(name, emp.name)) {
      perIp.fail(ipKey);
      perEmployee.fail(empKey);
      throw new HttpError(401, 'Nombre o DNI incorrectos. Revisá que estén bien escritos.');
    }
    perEmployee.reset(empKey);
    if (!emp.active) throw new HttpError(403, 'Tu usuario está desactivado. Consultá con el encargado.');
    return emp;
  }

  function when(row) {
    const d = new Date(row.entry_at);
    const date = t.localDate(d, opts.tz);
    const today = t.localDate(new Date(), opts.tz);
    const at = date === today ? `a las ${t.localTime(d, opts.tz)}` : `el ${t.displayDate(date)} a las ${t.localTime(d, opts.tz)}`;
    return row.building_name ? `${at} en ${row.building_name}` : at;
  }

  // El edificio se elige al marcar la entrada. Si no hay ninguno activo, no se pide.
  function entryBuilding(value) {
    const buildings = activeBuildings(db);
    if (!buildings.length) return null;
    const id = parseId(value);
    if (!id) throw new HttpError(400, 'Elegí el edificio en el que vas a trabajar.');
    const building = buildings.find((b) => b.id === id);
    if (!building) throw new HttpError(400, 'Ese edificio ya no está disponible. Elegí otro de la lista.');
    return building;
  }

  router.get('/config', (req, res) => {
    res.json({ appName: config.appName, timezone: config.timezone });
  });

  router.get('/edificios', (req, res) => {
    res.json(activeBuildings(db));
  });

  // Personas que pueden fichar (las activas), con sus edificios asignados.
  router.get('/empleados', (req, res) => {
    const { byEmployee } = assignments(db);
    const employees = db
      .prepare('SELECT id, name FROM employees WHERE active = 1')
      .all()
      .sort((a, b) => a.name.localeCompare(b.name, 'es'));
    res.json(
      employees.map((e) => ({
        id: e.id,
        name: e.name,
        building_ids: (byEmployee.get(e.id) || []).filter((b) => b.active).map((b) => b.id),
      }))
    );
  });

  router.post('/fichar', (req, res) => {
    const type = req.body?.type;
    if (type !== 'entrada' && type !== 'salida') throw new HttpError(400, 'Tipo de registro inválido.');
    const building = type === 'entrada' ? entryBuilding(req.body.building_id) : null;
    const emp = authenticate(req);
    const now = new Date();
    const nowIso = now.toISOString();
    const loc = parseLocation(req.body.location);
    const open = rec.findOpenRecord(db, emp.id, { ...opts, now });
    let id;

    if (type === 'entrada') {
      if (open) {
        throw new HttpError(409, `Ya tenés una entrada registrada ${when(open)}. Primero registrá la salida.`);
      }
      id = db
        .prepare(
          `INSERT INTO records (employee_id, building_id, entry_at, entry_lat, entry_lng, entry_accuracy, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(emp.id, building?.id ?? null, nowIso, loc?.lat ?? null, loc?.lng ?? null, loc?.accuracy ?? null, nowIso, nowIso)
        .lastInsertRowid;
    } else {
      if (!open) {
        throw new HttpError(409, 'No tenés una entrada abierta. Registrá primero la entrada; si te olvidaste, avisale al encargado.');
      }
      if (now - new Date(open.entry_at) < MIN_SHIFT_MS) {
        throw new HttpError(409, `Tu entrada se registró hace instantes (${when(open)}). Si querés marcar la salida, esperá un minuto.`);
      }
      db.prepare(
        `UPDATE records SET exit_at = ?, exit_lat = ?, exit_lng = ?, exit_accuracy = ?, updated_at = ? WHERE id = ?`
      ).run(nowIso, loc?.lat ?? null, loc?.lng ?? null, loc?.accuracy ?? null, nowIso, open.id);
      id = open.id;
    }

    const record = rec.serializeRecord(rec.getRecord(db, id), { ...opts, now });
    res.json({ ok: true, type, employee: emp.name, record });
  });

  router.post('/mis-registros', (req, res) => {
    const emp = authenticate(req);
    const now = new Date();
    const rows = db.prepare(`${rec.SELECT_RECORD} WHERE r.employee_id = ? ORDER BY r.entry_at DESC LIMIT 10`).all(emp.id);
    const records = rows.map((r) => rec.serializeRecord(r, { ...opts, now }));
    res.json({
      employee: emp.name,
      working: records.some((r) => r.status === 'abierto'),
      records,
    });
  });

  return router;
};
