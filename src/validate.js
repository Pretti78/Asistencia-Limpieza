'use strict';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Normaliza documento/legajo: sin puntos, espacios ni guiones; en mayúsculas. */
function normalizeDocument(value) {
  const doc = String(value ?? '')
    .replace(/[.\s-]/g, '')
    .toUpperCase();
  return /^[A-Z0-9]{1,20}$/.test(doc) ? doc : null;
}

function isValidPin(value) {
  return /^\d{4,6}$/.test(String(value ?? ''));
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

module.exports = { HttpError, normalizeDocument, isValidPin, cleanName, cleanNote, parseId, parseLocation };
