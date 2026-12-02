'use strict';
const crypto = require('node:crypto');

const KEYLEN = 32;
const SESSION_HOURS = 12;
const COOKIE = 'sid';

function hashSecret(secret) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(secret), salt, KEYLEN);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

function verifySecret(secret, stored) {
  const [scheme, saltB64, hashB64] = String(stored || '').split('$');
  if (scheme !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = crypto.scryptSync(String(secret), Buffer.from(saltB64, 'base64'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

// Hash usado para comparar en tiempo constante cuando el usuario no existe.
const DUMMY_HASH = hashSecret(crypto.randomBytes(8).toString('hex'));

// Contraseña inicial del usuario admin cuando no se define ADMIN_PASSWORD.
// Solo se guarda el hash (scrypt) de una contraseña aleatoria larga: la contraseña
// en sí la tiene quien instaló la app. Se cambia desde el panel (pestaña "Cuenta").
const INITIAL_ADMIN_HASH = 'scrypt$EJH0rXvAzYB/vUT4WUcSmA==$21x/6Fq/3kesbRShRbCtJDnzKXooCD2M3xpgkhhT8qc=';

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function createSession(db, adminId) {
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(new Date().toISOString());
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_HOURS * 3600 * 1000);
  db.prepare('INSERT INTO sessions (token_hash, admin_id, expires_at) VALUES (?, ?, ?)').run(
    sha256(token),
    adminId,
    expires.toISOString()
  );
  return { token, maxAge: SESSION_HOURS * 3600 };
}

function findSession(db, token) {
  if (!token) return null;
  return db
    .prepare(
      `SELECT a.id, a.username FROM sessions s
         JOIN admins a ON a.id = s.admin_id
        WHERE s.token_hash = ? AND s.expires_at > ?`
    )
    .get(sha256(token), new Date().toISOString());
}

function deleteSession(db, token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const key = part.slice(0, i).trim();
    if (key) out[key] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function sessionCookie(req, token, maxAge) {
  const attrs = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAge}`];
  if (req.secure) attrs.push('Secure');
  return attrs.join('; ');
}

function getSessionToken(req) {
  return parseCookies(req.headers.cookie)[COOKIE];
}

/** Limita intentos fallidos por clave dentro de una ventana de tiempo. */
class RateLimiter {
  constructor({ max, windowMs }) {
    this.max = max;
    this.windowMs = windowMs;
    this.hits = new Map();
  }

  entry(key) {
    const now = Date.now();
    let e = this.hits.get(key);
    if (!e || now - e.start > this.windowMs) {
      e = { count: 0, start: now };
      this.hits.set(key, e);
    }
    if (this.hits.size > 10000) {
      for (const [k, v] of this.hits) if (now - v.start > this.windowMs) this.hits.delete(k);
    }
    return e;
  }

  blocked(key) {
    return this.entry(key).count >= this.max;
  }

  fail(key) {
    this.entry(key).count++;
  }

  reset(key) {
    this.hits.delete(key);
  }
}

/**
 * Crea el primer administrador si no existe ninguno, con ADMIN_PASSWORD o, si no
 * está definida, con la contraseña inicial. Devuelve qué se usó, o null si ya existía.
 */
function ensureAdmin(db, { username, password }) {
  const count = db.prepare('SELECT COUNT(*) AS n FROM admins').get().n;
  if (count > 0) return null;
  const hash = password ? hashSecret(password) : INITIAL_ADMIN_HASH;
  db.prepare('INSERT INTO admins (username, password_hash, created_at) VALUES (?, ?, ?)').run(
    username,
    hash,
    new Date().toISOString()
  );
  return { username, fromEnv: Boolean(password) };
}

module.exports = {
  hashSecret,
  verifySecret,
  DUMMY_HASH,
  INITIAL_ADMIN_HASH,
  createSession,
  findSession,
  deleteSession,
  sessionCookie,
  getSessionToken,
  RateLimiter,
  ensureAdmin,
};
