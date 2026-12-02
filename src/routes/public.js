'use strict';
const express = require('express');
const { verifySecret, DUMMY_HASH, RateLimiter } = require('../auth');
const rec = require('../records');
const t = require('../time');
const { HttpError, normalizeDocument, isValidPin, parseLocation } = require('../validate');

const WINDOW = 15 * 60 * 1000;
const MIN_SHIFT_MS = 60 * 1000; // evita una salida accidental justo después de la entrada

module.exports = function publicRoutes({ db, config }) {
  const router = express.Router();
  const perEmployee = new RateLimiter({ max: 5, windowMs: WINDOW });
  const perIp = new RateLimiter({ max: 30, windowMs: WINDOW });
  const opts = { tz: config.timezone, maxShiftHours: config.maxShiftHours };

  function authenticate(req) {
    const document = normalizeDocument(req.body?.document);
    const pin = String(req.body?.pin ?? '').trim();
    if (!document || !isValidPin(pin)) {
      throw new HttpError(400, 'Ingresá tu documento y tu PIN (4 a 6 números).');
    }
    const ipKey = req.ip;
    const empKey = `${req.ip}|${document}`;
    if (perIp.blocked(ipKey) || perEmployee.blocked(empKey)) {
      throw new HttpError(429, 'Demasiados intentos fallidos. Esperá 15 minutos o pedile ayuda al encargado.');
    }
    const emp = db.prepare('SELECT * FROM employees WHERE document = ?').get(document);
    const pinOk = verifySecret(pin, emp ? emp.pin_hash : DUMMY_HASH);
    if (!emp || !pinOk) {
      perIp.fail(ipKey);
      perEmployee.fail(empKey);
      throw new HttpError(401, 'Documento o PIN incorrectos.');
    }
    perEmployee.reset(empKey);
    if (!emp.active) throw new HttpError(403, 'Tu usuario está desactivado. Consultá con el encargado.');
    return emp;
  }

  function when(row) {
    const d = new Date(row.entry_at);
    const date = t.localDate(d, opts.tz);
    const today = t.localDate(new Date(), opts.tz);
    return date === today ? `a las ${t.localTime(d, opts.tz)}` : `el ${t.displayDate(date)} a las ${t.localTime(d, opts.tz)}`;
  }

  router.get('/config', (req, res) => {
    res.json({ appName: config.appName, timezone: config.timezone });
  });

  router.post('/fichar', (req, res) => {
    const type = req.body?.type;
    if (type !== 'entrada' && type !== 'salida') throw new HttpError(400, 'Tipo de registro inválido.');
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
          `INSERT INTO records (employee_id, entry_at, entry_lat, entry_lng, entry_accuracy, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(emp.id, nowIso, loc?.lat ?? null, loc?.lng ?? null, loc?.accuracy ?? null, nowIso, nowIso).lastInsertRowid;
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
    const rows = db
      .prepare(
        `SELECT r.*, e.name AS employee_name, e.document AS employee_document
           FROM records r JOIN employees e ON e.id = r.employee_id
          WHERE r.employee_id = ? ORDER BY r.entry_at DESC LIMIT 10`
      )
      .all(emp.id);
    const records = rows.map((r) => rec.serializeRecord(r, { ...opts, now }));
    res.json({
      employee: emp.name,
      working: records.some((r) => r.status === 'abierto'),
      records,
    });
  });

  return router;
};
