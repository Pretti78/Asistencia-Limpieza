'use strict';
// Utilidades de fecha/hora que trabajan siempre en la zona horaria configurada,
// sin depender de la zona horaria del servidor. En la base se guarda UTC (ISO).

const formatters = new Map();

function formatter(tz) {
  if (!formatters.has(tz)) {
    formatters.set(
      tz,
      new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    );
  }
  return formatters.get(tz);
}

function parts(date, tz) {
  const out = {};
  for (const p of formatter(tz).formatToParts(date)) {
    if (p.type !== 'literal') out[p.type] = p.value;
  }
  return out;
}

/** 'YYYY-MM-DD' en la zona horaria dada. */
function localDate(date, tz) {
  const p = parts(date, tz);
  return `${p.year}-${p.month}-${p.day}`;
}

/** 'HH:MM' en la zona horaria dada. */
function localTime(date, tz) {
  const p = parts(date, tz);
  return `${p.hour}:${p.minute}`;
}

/** 'YYYY-MM-DDTHH:MM' (formato de <input type="datetime-local">). */
function localInput(date, tz) {
  return `${localDate(date, tz)}T${localTime(date, tz)}`;
}

function offsetMs(date, tz) {
  const p = parts(date, tz);
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const INPUT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2})?$/;

function isValidDate(str) {
  const m = DATE_RE.exec(String(str || ''));
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

/** Convierte fecha y hora locales (en tz) a un Date (instante UTC). */
function zonedToUtc(y, mo, d, h, mi, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const off1 = offsetMs(new Date(guess), tz);
  let t = guess - off1;
  const off2 = offsetMs(new Date(t), tz);
  if (off2 !== off1) t = guess - off2;
  return new Date(t);
}

/** Inicio del día local 'YYYY-MM-DD' como Date (UTC). */
function startOfLocalDay(dateStr, tz) {
  const m = DATE_RE.exec(dateStr);
  return zonedToUtc(+m[1], +m[2], +m[3], 0, 0, tz);
}

/** Parsea 'YYYY-MM-DDTHH:MM' interpretado en tz. Devuelve Date o null. */
function parseLocalInput(str, tz) {
  const m = INPUT_RE.exec(String(str || ''));
  if (!m) return null;
  if (!isValidDate(`${m[1]}-${m[2]}-${m[3]}`)) return null;
  const h = +m[4];
  const mi = +m[5];
  if (h > 23 || mi > 59) return null;
  return zonedToUtc(+m[1], +m[2], +m[3], h, mi, tz);
}

function addDays(dateStr, n) {
  const m = DATE_RE.exec(dateStr);
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + n));
  return d.toISOString().slice(0, 10);
}

function daysBetween(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

/** Minutos como 'H:MM'. */
function formatMinutes(min) {
  if (min == null) return '';
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return `${h}:${String(m).padStart(2, '0')}`;
}

/** 'YYYY-MM-DD' -> 'DD/MM/YYYY' */
function displayDate(dateStr) {
  const [y, m, d] = dateStr.split('-');
  return `${d}/${m}/${y}`;
}

module.exports = {
  localDate,
  localTime,
  localInput,
  isValidDate,
  startOfLocalDay,
  parseLocalInput,
  addDays,
  daysBetween,
  formatMinutes,
  displayDate,
};
