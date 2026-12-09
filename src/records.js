'use strict';
const t = require('./time');
const { compareNames } = require('./buildings');

const SELECT_RECORD = `
  SELECT r.*, e.name AS employee_name, e.document AS employee_document, b.name AS building_name
    FROM records r
    JOIN employees e ON e.id = r.employee_id
    LEFT JOIN buildings b ON b.id = r.building_id`;

/**
 * Estado de un registro:
 *  - completo:   tiene entrada y salida
 *  - abierto:    sin salida, dentro de la duración máxima de jornada (está trabajando)
 *  - sin_salida: sin salida y ya pasó la duración máxima (se olvidó de marcar la salida)
 */
function recordStatus(row, now, maxShiftHours) {
  if (row.exit_at) return 'completo';
  const ageMs = now.getTime() - Date.parse(row.entry_at);
  return ageMs <= maxShiftHours * 3600 * 1000 ? 'abierto' : 'sin_salida';
}

function location(lat, lng, accuracy) {
  if (lat == null || lng == null) return null;
  return {
    lat,
    lng,
    accuracy: accuracy == null ? null : Math.round(accuracy),
    url: `https://www.google.com/maps?q=${lat},${lng}`,
  };
}

function serializeRecord(row, { tz, maxShiftHours, now = new Date() }) {
  const entry = new Date(row.entry_at);
  const exit = row.exit_at ? new Date(row.exit_at) : null;
  const minutes = exit ? Math.max(0, Math.round((exit - entry) / 60000)) : null;
  const date = t.localDate(entry, tz);
  const exitDate = exit ? t.localDate(exit, tz) : null;
  return {
    id: row.id,
    employee_id: row.employee_id,
    employee_name: row.employee_name,
    employee_document: row.employee_document,
    building_id: row.building_id ?? null,
    building_name: row.building_name ?? null,
    date,
    date_display: t.displayDate(date),
    entry_at: row.entry_at,
    exit_at: row.exit_at,
    entry_time: t.localTime(entry, tz),
    exit_time: exit ? t.localTime(exit, tz) : null,
    exit_date_display: exit && exitDate !== date ? t.displayDate(exitDate) : null,
    entry_input: t.localInput(entry, tz),
    exit_input: exit ? t.localInput(exit, tz) : null,
    minutes,
    duration: t.formatMinutes(minutes),
    status: recordStatus(row, now, maxShiftHours),
    manual: !!row.manual,
    note: row.note || '',
    entry_location: location(row.entry_lat, row.entry_lng, row.entry_accuracy),
    exit_location: location(row.exit_lat, row.exit_lng, row.exit_accuracy),
  };
}

/** Registro abierto (sin salida y dentro de la jornada máxima) de un empleado. */
function findOpenRecord(db, employeeId, { maxShiftHours, now = new Date() }) {
  const since = new Date(now.getTime() - maxShiftHours * 3600 * 1000).toISOString();
  return db
    .prepare(
      `${SELECT_RECORD}
        WHERE r.employee_id = ? AND r.exit_at IS NULL AND r.entry_at >= ?
        ORDER BY r.entry_at DESC LIMIT 1`
    )
    .get(employeeId, since);
}

function getRecord(db, id) {
  return db.prepare(`${SELECT_RECORD} WHERE r.id = ?`).get(id);
}

/** Registros cuya entrada cae entre las fechas locales from..to (inclusive). */
function listRecords(db, { from, to, employeeId, buildingId }, { tz }) {
  const start = t.startOfLocalDay(from, tz).toISOString();
  const end = t.startOfLocalDay(t.addDays(to, 1), tz).toISOString();
  const params = [start, end];
  let where = 'r.entry_at >= ? AND r.entry_at < ?';
  if (employeeId) {
    where += ' AND r.employee_id = ?';
    params.push(employeeId);
  }
  if (buildingId) {
    where += ' AND r.building_id = ?';
    params.push(buildingId);
  }
  return db.prepare(`${SELECT_RECORD} WHERE ${where} ORDER BY r.entry_at, e.name`).all(...params);
}

function buildReport(db, filters, opts) {
  const now = opts.now || new Date();
  const records = listRecords(db, filters, opts).map((r) => serializeRecord(r, { ...opts, now }));

  const byEmployee = new Map();
  for (const r of records) {
    let s = byEmployee.get(r.employee_id);
    if (!s) {
      s = {
        employee_id: r.employee_id,
        employee_name: r.employee_name,
        employee_document: r.employee_document,
        days: new Set(),
        closedDays: new Set(),
        records: 0,
        minutes: 0,
        incomplete: 0,
        open: 0,
      };
      byEmployee.set(r.employee_id, s);
    }
    s.days.add(r.date);
    s.records++;
    if (r.minutes != null) {
      s.minutes += r.minutes;
      s.closedDays.add(r.date);
    }
    if (r.status === 'sin_salida') s.incomplete++;
    if (r.status === 'abierto') s.open++;
  }

  const summary = [...byEmployee.values()]
    .map(({ closedDays, ...s }) => ({
      ...s,
      days: s.days.size,
      hours: t.formatMinutes(s.minutes),
      // El promedio solo considera días con jornadas cerradas (con entrada y salida).
      avg_per_day: t.formatMinutes(closedDays.size ? s.minutes / closedDays.size : 0),
    }))
    .sort((a, b) => a.employee_name.localeCompare(b.employee_name, 'es'));

  const totalMinutes = summary.reduce((acc, s) => acc + s.minutes, 0);
  return {
    from: filters.from,
    to: filters.to,
    summary,
    by_building: summarizeByBuilding(records),
    records,
    totals: {
      employees: summary.length,
      records: records.length,
      minutes: totalMinutes,
      hours: t.formatMinutes(totalMinutes),
      incomplete: summary.reduce((acc, s) => acc + s.incomplete, 0),
    },
  };
}

/** Resumen por edificio. Los registros sin edificio (anteriores a esta función) van al final. */
function summarizeByBuilding(records) {
  const map = new Map();
  for (const r of records) {
    const key = r.building_id ?? 0;
    let s = map.get(key);
    if (!s) {
      s = {
        building_id: r.building_id,
        building_name: r.building_name ?? 'Sin edificio',
        employees: new Set(),
        days: new Set(),
        records: 0,
        minutes: 0,
        incomplete: 0,
      };
      map.set(key, s);
    }
    s.employees.add(r.employee_id);
    s.days.add(r.date);
    s.records++;
    if (r.minutes != null) s.minutes += r.minutes;
    if (r.status === 'sin_salida') s.incomplete++;
  }
  return [...map.values()]
    .map((s) => ({ ...s, employees: s.employees.size, days: s.days.size, hours: t.formatMinutes(s.minutes) }))
    .sort((a, b) => (a.building_id == null) - (b.building_id == null) || compareNames(a.building_name, b.building_name));
}

// ---------- CSV (separador ";" y BOM para que Excel en español lo abra bien) ----------

function csvCell(value) {
  let s = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // evita inyección de fórmulas
  if (/[;"\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

function csv(rows) {
  return '﻿' + rows.map((row) => row.map(csvCell).join(';')).join('\r\n') + '\r\n';
}

function decimalHours(minutes) {
  if (minutes == null) return '';
  return (minutes / 60).toFixed(2).replace('.', ',');
}

const STATUS_LABEL = { completo: 'Completo', abierto: 'En curso', sin_salida: 'Sin salida' };

function reportCsv(report, type) {
  if (type === 'resumen') {
    return csv([
      ['Empleado', 'DNI', 'Días trabajados', 'Registros', 'Horas (h:mm)', 'Horas (decimal)', 'Promedio por día', 'Sin salida'],
      ...report.summary.map((s) => [
        s.employee_name,
        s.employee_document,
        s.days,
        s.records,
        s.hours,
        decimalHours(s.minutes),
        s.avg_per_day,
        s.incomplete,
      ]),
      ['TOTAL', '', '', report.totals.records, report.totals.hours, decimalHours(report.totals.minutes), '', report.totals.incomplete],
    ]);
  }
  if (type === 'edificios') {
    return csv([
      ['Edificio', 'Empleados', 'Días', 'Registros', 'Horas (h:mm)', 'Horas (decimal)', 'Sin salida'],
      ...report.by_building.map((s) => [
        s.building_name,
        s.employees,
        s.days,
        s.records,
        s.hours,
        decimalHours(s.minutes),
        s.incomplete,
      ]),
      ['TOTAL', report.totals.employees, '', report.totals.records, report.totals.hours, decimalHours(report.totals.minutes), report.totals.incomplete],
    ]);
  }
  return csv([
    ['Fecha', 'Empleado', 'DNI', 'Edificio', 'Entrada', 'Salida', 'Horas (h:mm)', 'Horas (decimal)', 'Estado', 'Corregido manualmente', 'Nota', 'Ubicación entrada', 'Ubicación salida'],
    ...report.records.map((r) => [
      r.date_display,
      r.employee_name,
      r.employee_document,
      r.building_name ?? '',
      r.entry_time,
      r.exit_time ? (r.exit_date_display ? `${r.exit_date_display} ${r.exit_time}` : r.exit_time) : '',
      r.duration,
      decimalHours(r.minutes),
      STATUS_LABEL[r.status],
      r.manual ? 'Sí' : 'No',
      r.note,
      r.entry_location ? r.entry_location.url : '',
      r.exit_location ? r.exit_location.url : '',
    ]),
  ]);
}

module.exports = {
  SELECT_RECORD,
  serializeRecord,
  findOpenRecord,
  getRecord,
  buildReport,
  reportCsv,
};
