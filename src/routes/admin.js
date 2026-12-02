'use strict';
const express = require('express');
const auth = require('../auth');
const rec = require('../records');
const t = require('../time');
const { HttpError, normalizeDocument, isValidPin, cleanName, cleanNote, parseId } = require('../validate');

const MAX_RANGE_DAYS = 366;
const MAX_RECORD_HOURS = 24;

module.exports = function adminRoutes({ db, config }) {
  const router = express.Router();
  const loginLimiter = new auth.RateLimiter({ max: 10, windowMs: 15 * 60 * 1000 });
  const opts = { tz: config.timezone, maxShiftHours: config.maxShiftHours };

  // ---------- Sesión ----------

  router.post('/login', (req, res) => {
    const username = String(req.body?.username ?? '').trim();
    const password = String(req.body?.password ?? '');
    const key = `${req.ip}|${username.toLowerCase()}`;
    if (loginLimiter.blocked(key)) throw new HttpError(429, 'Demasiados intentos. Esperá 15 minutos.');
    const admin = db.prepare('SELECT * FROM admins WHERE username = ?').get(username);
    const ok = auth.verifySecret(password, admin ? admin.password_hash : auth.DUMMY_HASH);
    if (!admin || !ok) {
      loginLimiter.fail(key);
      throw new HttpError(401, 'Usuario o contraseña incorrectos.');
    }
    loginLimiter.reset(key);
    const { token, maxAge } = auth.createSession(db, admin.id);
    res.setHeader('Set-Cookie', auth.sessionCookie(req, token, maxAge));
    res.json({ username: admin.username });
  });

  router.post('/logout', (req, res) => {
    auth.deleteSession(db, auth.getSessionToken(req));
    res.setHeader('Set-Cookie', auth.sessionCookie(req, '', 0));
    res.json({ ok: true });
  });

  router.use((req, res, next) => {
    const token = auth.getSessionToken(req);
    const admin = auth.findSession(db, token);
    if (!admin) throw new HttpError(401, 'Tu sesión venció. Ingresá de nuevo.');
    req.admin = admin;
    req.sessionToken = token;
    next();
  });

  router.get('/me', (req, res) => {
    res.json({ username: req.admin.username, appName: config.appName, timezone: config.timezone });
  });

  router.post('/password', (req, res) => {
    const current = String(req.body?.current ?? '');
    const next = String(req.body?.next ?? '');
    const admin = db.prepare('SELECT * FROM admins WHERE id = ?').get(req.admin.id);
    if (!auth.verifySecret(current, admin.password_hash)) throw new HttpError(400, 'La contraseña actual no es correcta.');
    if (next.length < 8) throw new HttpError(400, 'La nueva contraseña debe tener al menos 8 caracteres.');
    db.transaction(() => {
      db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(auth.hashSecret(next), admin.id);
      db.prepare('DELETE FROM sessions WHERE admin_id = ?').run(admin.id);
    })();
    const { token, maxAge } = auth.createSession(db, admin.id);
    res.setHeader('Set-Cookie', auth.sessionCookie(req, token, maxAge));
    res.json({ ok: true });
  });

  // ---------- Empleados ----------

  function getEmployee(id) {
    const emp = db.prepare('SELECT id, name, document, active, created_at FROM employees WHERE id = ?').get(id);
    if (!emp) throw new HttpError(404, 'Empleado no encontrado.');
    return emp;
  }

  function publicEmployee(e) {
    return { id: e.id, name: e.name, document: e.document, active: !!e.active, record_count: e.record_count ?? undefined };
  }

  function uniqueGuard(fn) {
    try {
      return fn();
    } catch (err) {
      if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new HttpError(409, 'Ya existe un empleado con ese documento.');
      throw err;
    }
  }

  router.get('/employees', (req, res) => {
    const rows = db
      .prepare(
        `SELECT e.id, e.name, e.document, e.active,
                (SELECT COUNT(*) FROM records r WHERE r.employee_id = e.id) AS record_count
           FROM employees e`
      )
      .all()
      .sort((a, b) => b.active - a.active || a.name.localeCompare(b.name, 'es'));
    res.json(rows.map(publicEmployee));
  });

  router.post('/employees', (req, res) => {
    const name = cleanName(req.body?.name);
    const document = normalizeDocument(req.body?.document);
    const pin = String(req.body?.pin ?? '');
    if (!name) throw new HttpError(400, 'Ingresá el nombre del empleado.');
    if (!document) throw new HttpError(400, 'Documento inválido: usá solo números o letras (máx. 20).');
    if (!isValidPin(pin)) throw new HttpError(400, 'El PIN debe tener entre 4 y 6 números.');
    const id = uniqueGuard(
      () =>
        db
          .prepare('INSERT INTO employees (name, document, pin_hash, active, created_at) VALUES (?, ?, ?, 1, ?)')
          .run(name, document, auth.hashSecret(pin), new Date().toISOString()).lastInsertRowid
    );
    res.status(201).json(publicEmployee(getEmployee(id)));
  });

  router.patch('/employees/:id', (req, res) => {
    const id = parseId(req.params.id);
    const emp = getEmployee(id);
    const body = req.body || {};
    const name = body.name === undefined ? emp.name : cleanName(body.name);
    const document = body.document === undefined ? emp.document : normalizeDocument(body.document);
    const active = body.active === undefined ? emp.active : body.active ? 1 : 0;
    if (!name) throw new HttpError(400, 'Ingresá el nombre del empleado.');
    if (!document) throw new HttpError(400, 'Documento inválido: usá solo números o letras (máx. 20).');
    const hasPin = body.pin !== undefined && body.pin !== '';
    if (hasPin && !isValidPin(body.pin)) throw new HttpError(400, 'El PIN debe tener entre 4 y 6 números.');
    uniqueGuard(() => {
      db.prepare('UPDATE employees SET name = ?, document = ?, active = ? WHERE id = ?').run(name, document, active, id);
      if (hasPin) db.prepare('UPDATE employees SET pin_hash = ? WHERE id = ?').run(auth.hashSecret(String(body.pin)), id);
    });
    res.json(publicEmployee(getEmployee(id)));
  });

  router.delete('/employees/:id', (req, res) => {
    const id = parseId(req.params.id);
    getEmployee(id);
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM records WHERE employee_id = ?').get(id);
    if (n > 0) {
      throw new HttpError(409, 'Este empleado tiene registros de asistencia. Desactivalo en lugar de eliminarlo para conservar el historial.');
    }
    db.prepare('DELETE FROM employees WHERE id = ?').run(id);
    res.json({ ok: true });
  });

  // ---------- Hoy ----------

  router.get('/today', (req, res) => {
    const now = new Date();
    const today = t.localDate(now, opts.tz);
    const start = t.startOfLocalDay(today, opts.tz).toISOString();
    const openSince = new Date(now.getTime() - opts.maxShiftHours * 3600 * 1000).toISOString();

    const employees = db
      .prepare('SELECT id, name, document FROM employees WHERE active = 1')
      .all()
      .sort((a, b) => a.name.localeCompare(b.name, 'es'));
    const rows = db
      .prepare(
        `SELECT r.*, e.name AS employee_name, e.document AS employee_document
           FROM records r JOIN employees e ON e.id = r.employee_id
          WHERE r.entry_at >= ? OR (r.exit_at IS NULL AND r.entry_at >= ?)
          ORDER BY r.entry_at`
      )
      .all(start, openSince)
      .map((r) => rec.serializeRecord(r, { ...opts, now }));

    const list = employees.map((e) => {
      const mine = rows.filter((r) => r.employee_id === e.id);
      const open = mine.find((r) => r.status === 'abierto');
      const done = mine.filter((r) => r.minutes != null);
      let minutes = done.reduce((acc, r) => acc + r.minutes, 0);
      if (open) minutes += Math.max(0, Math.round((now - new Date(open.entry_at)) / 60000));
      const status = open ? 'adentro' : mine.length ? 'salio' : 'sin_registro';
      return {
        id: e.id,
        name: e.name,
        document: e.document,
        status,
        first_entry: mine[0]?.entry_time ?? null,
        last_exit: !open && done.length ? done[done.length - 1].exit_time : null,
        minutes,
        duration: t.formatMinutes(minutes),
        records: mine,
      };
    });

    const since = t.startOfLocalDay(t.addDays(today, -31), opts.tz).toISOString();
    const incomplete = db
      .prepare(
        `SELECT r.*, e.name AS employee_name, e.document AS employee_document
           FROM records r JOIN employees e ON e.id = r.employee_id
          WHERE r.exit_at IS NULL AND r.entry_at >= ? AND r.entry_at < ?
          ORDER BY r.entry_at DESC`
      )
      .all(since, openSince)
      .map((r) => rec.serializeRecord(r, { ...opts, now }));

    res.json({
      date: today,
      date_display: t.displayDate(today),
      counts: {
        adentro: list.filter((e) => e.status === 'adentro').length,
        salio: list.filter((e) => e.status === 'salio').length,
        sin_registro: list.filter((e) => e.status === 'sin_registro').length,
      },
      employees: list,
      incomplete,
    });
  });

  // ---------- Reportes ----------

  function reportFilters(query) {
    const from = String(query.from || '');
    const to = String(query.to || '');
    if (!t.isValidDate(from) || !t.isValidDate(to)) throw new HttpError(400, 'Elegí un rango de fechas válido.');
    if (from > to) throw new HttpError(400, 'La fecha "desde" no puede ser posterior a "hasta".');
    if (t.daysBetween(from, to) > MAX_RANGE_DAYS) throw new HttpError(400, 'El rango máximo es de un año.');
    let employeeId = null;
    if (query.employee_id) {
      employeeId = parseId(query.employee_id);
      if (!employeeId) throw new HttpError(400, 'Empleado inválido.');
    }
    return { from, to, employeeId };
  }

  router.get('/report', (req, res) => {
    res.json(rec.buildReport(db, reportFilters(req.query), opts));
  });

  router.get('/report.csv', (req, res) => {
    const filters = reportFilters(req.query);
    const type = req.query.type === 'resumen' ? 'resumen' : 'detalle';
    const report = rec.buildReport(db, filters, opts);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="asistencia-${type}-${filters.from}_a_${filters.to}.csv"`);
    res.send(rec.reportCsv(report, type));
  });

  // ---------- Registros (correcciones manuales) ----------

  function recordInput(body, employeeId, excludeId) {
    const entry = t.parseLocalInput(body.entry, opts.tz);
    if (!entry) throw new HttpError(400, 'Fecha y hora de entrada inválidas.');
    let exit = null;
    if (body.exit) {
      exit = t.parseLocalInput(body.exit, opts.tz);
      if (!exit) throw new HttpError(400, 'Fecha y hora de salida inválidas.');
      if (exit <= entry) throw new HttpError(400, 'La salida debe ser posterior a la entrada.');
      if (exit - entry > MAX_RECORD_HOURS * 3600 * 1000) throw new HttpError(400, `Un registro no puede superar las ${MAX_RECORD_HOURS} horas.`);
    }
    const limit = Date.now() + 5 * 60 * 1000;
    if (entry > limit || (exit && exit > limit)) throw new HttpError(400, 'No se pueden cargar horarios futuros.');

    // Superposición con otros registros del mismo empleado. Un registro sin salida
    // cuenta como un instante (su entrada).
    const overlap = db
      .prepare(
        `SELECT entry_at FROM records
          WHERE employee_id = ? AND id != ? AND entry_at < ? AND COALESCE(exit_at, entry_at) > ?
          ORDER BY entry_at LIMIT 1`
      )
      .get(employeeId, excludeId || 0, (exit || entry).toISOString(), entry.toISOString());
    if (overlap) {
      const d = new Date(overlap.entry_at);
      throw new HttpError(409, `Se superpone con otro registro del mismo empleado (${t.displayDate(t.localDate(d, opts.tz))} ${t.localTime(d, opts.tz)}).`);
    }
    return { entry: entry.toISOString(), exit: exit ? exit.toISOString() : null, note: cleanNote(body.note) };
  }

  router.post('/records', (req, res) => {
    const body = req.body || {};
    const employeeId = parseId(body.employee_id);
    if (!employeeId) throw new HttpError(400, 'Elegí un empleado.');
    getEmployee(employeeId);
    const data = recordInput(body, employeeId, null);
    const nowIso = new Date().toISOString();
    const id = db
      .prepare(
        `INSERT INTO records (employee_id, entry_at, exit_at, manual, note, created_at, updated_at)
         VALUES (?, ?, ?, 1, ?, ?, ?)`
      )
      .run(employeeId, data.entry, data.exit, data.note, nowIso, nowIso).lastInsertRowid;
    res.status(201).json(rec.serializeRecord(rec.getRecord(db, id), opts));
  });

  router.patch('/records/:id', (req, res) => {
    const id = parseId(req.params.id);
    const row = id && rec.getRecord(db, id);
    if (!row) throw new HttpError(404, 'Registro no encontrado.');
    const data = recordInput(req.body || {}, row.employee_id, id);
    db.prepare('UPDATE records SET entry_at = ?, exit_at = ?, note = ?, manual = 1, updated_at = ? WHERE id = ?').run(
      data.entry,
      data.exit,
      data.note,
      new Date().toISOString(),
      id
    );
    res.json(rec.serializeRecord(rec.getRecord(db, id), opts));
  });

  router.delete('/records/:id', (req, res) => {
    const id = parseId(req.params.id);
    const info = db.prepare('DELETE FROM records WHERE id = ?').run(id || 0);
    if (!info.changes) throw new HttpError(404, 'Registro no encontrado.');
    res.json({ ok: true });
  });

  return router;
};
