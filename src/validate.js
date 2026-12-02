'use strict';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Normaliza un DNI: sin puntos, espacios ni guiones. Devuelve null si no es válido. */
function normalizeDni(value) {
  const dni = String(value ?? '').replace(/[.\s-]/g, '');
  return /^\d{6,10}$/.test(dni) ? dni : null;
}

/** Palabras de un nombre en minúsculas y sin acentos: "María  Pérez" -> ['maria', 'perez'] */
function nameWords(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * ¿El nombre escrito corresponde al registrado? No distingue mayúsculas, acentos
 * ni el orden, y acepta omitir un segundo nombre ("Maria Perez" para
 * "María José Pérez"). Exige nombre y apellido (2 palabras) salvo que el
 * registrado tenga una sola.
 */
function nameMatches(typed, registered) {
  const t = nameWords(typed);
  const r = nameWords(registered);
  if (!t.length || t.length < Math.min(2, r.length)) return false;
  return t.every((w) => r.includes(w));
}

function cleanName(value) {
  const name = String(value ?? '').trim().replace(/\s+/g, ' ');
  return name.length >= 1 && name.length <= 100 ? name : null;
}

function cleanNote(value) {
  const note = String(value ?? '').trim();
  return note.slice(0, 500);
}

function parseId(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function parseLocation(loc) {
  if (!loc || typeof loc !== 'object') return null;
  const lat = Number(loc.lat);
  const lng = Number(loc.lng);
  const accuracy = loc.accuracy == null ? null : Number(loc.accuracy);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return {
    lat: Math.round(lat * 1e6) / 1e6,
    lng: Math.round(lng * 1e6) / 1e6,
    accuracy: Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null,
  };
}

module.exports = { HttpError, normalizeDni, nameMatches, cleanName, cleanNote, parseId, parseLocation };
