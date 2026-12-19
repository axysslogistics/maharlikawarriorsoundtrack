// Logins, password hashing, sessions and login rate limiting.
//
// Two roles only:
//   admin  - the single master admin. Username + password hash live in Vercel
//            environment variables (ADMIN_USERNAME, ADMIN_PASSWORD_HASH), never in the database or code.
//   viewer - read-only sub-users stored in the database with hashed passwords.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { q, one } from './db.js';
import { HttpError, getCookie, clientIp } from './http.js';

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
export const COOKIE = '__Host-mws_session';
const ADMIN_TTL_H = 12;
const VIEWER_TTL_H = 24 * 7;

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(String(password).normalize('NFKC'), salt, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  try {
    const [algo, N, r, p, saltB64, keyB64] = String(stored).split('$');
    if (algo !== 'scrypt') return false;
    const expected = Buffer.from(keyB64, 'base64');
    const key = await scrypt(String(password).normalize('NFKC'), Buffer.from(saltB64, 'base64'), expected.length, {
      N: Number(N), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem,
    });
    return expected.length > 0 && crypto.timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}

// A real hash of a random password, used so failed lookups take as long as real ones.
let dummyHash = null;
async function getDummyHash() {
  if (!dummyHash) dummyHash = await hashPassword(crypto.randomBytes(16).toString('hex'));
  return dummyHash;
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function adminConfigured() {
  return Boolean(process.env.ADMIN_USERNAME && process.env.ADMIN_PASSWORD_HASH);
}

// Changing ADMIN_PASSWORD_HASH in Vercel logs out every existing admin session.
function adminFingerprint() {
  return sha256(`${process.env.ADMIN_USERNAME}|${process.env.ADMIN_PASSWORD_HASH}`).slice(0, 32);
}

function sameText(a, b) {
  const x = Buffer.from(sha256(String(a)));
  const y = Buffer.from(sha256(String(b)));
  return crypto.timingSafeEqual(x, y);
}

export function isAdminUsername(username) {
  return Boolean(process.env.ADMIN_USERNAME) && sameText(username.toLowerCase(), process.env.ADMIN_USERNAME.toLowerCase());
}

const LIMIT_WINDOW_MIN = 15;
const MAX_FAILS_PER_IP = 10;
const MAX_FAILS_PER_USER = 5;

export async function login(request, usernameRaw, password) {
  const username = String(usernameRaw || '').trim().toLowerCase().slice(0, 100);
  const ip = clientIp(request);
  if (!username || !password) throw new HttpError(400, 'Enter your username and password.');

  const counts = await one(
    `SELECT
       count(*) FILTER (WHERE ip = $1 AND NOT ok)::int AS ip_fails,
       count(*) FILTER (WHERE username = $2 AND NOT ok)::int AS user_fails
     FROM login_attempts WHERE at > now() - ($3 || ' minutes')::interval`,
    [ip, username, String(LIMIT_WINDOW_MIN)],
  );
  if (counts.ip_fails >= MAX_FAILS_PER_IP || counts.user_fails >= MAX_FAILS_PER_USER) {
    throw new HttpError(429, `Too many failed attempts. Try again in ${LIMIT_WINDOW_MIN} minutes.`);
  }

  let result = null;
  if (isAdminUsername(username)) {
    if (adminConfigured() && (await verifyPassword(password, process.env.ADMIN_PASSWORD_HASH))) {
      result = { role: 'admin', viewerId: null, name: 'Master admin' };
    }
  } else {
    const v = await one(`SELECT id, name, pass_hash, active FROM viewers WHERE username = $1`, [username]);
    const ok = await verifyPassword(password, v ? v.pass_hash : await getDummyHash());
    if (v && ok && v.active) result = { role: 'viewer', viewerId: v.id, name: v.name };
  }

  await q(`INSERT INTO login_attempts (ip, username, ok) VALUES ($1, $2, $3)`, [ip, username, Boolean(result)]);
  await q(`DELETE FROM login_attempts WHERE at < now() - interval '2 days'`);
  if (!result) throw new HttpError(401, 'Wrong username or password, or the account is turned off.');

  if (result.role === 'viewer') {
    await q(`UPDATE viewers SET last_login_at = now() WHERE id = $1`, [result.viewerId]);
  }
  const token = crypto.randomBytes(32).toString('base64url');
  const ttl = result.role === 'admin' ? ADMIN_TTL_H : VIEWER_TTL_H;
  await q(
    `INSERT INTO sessions (id_hash, role, viewer_id, admin_fp, expires_at)
     VALUES ($1, $2, $3, $4, now() + ($5 || ' hours')::interval)`,
    [sha256(token), result.role, result.viewerId, result.role === 'admin' ? adminFingerprint() : null, String(ttl)],
  );
  await q(`DELETE FROM sessions WHERE expires_at < now()`);
  return { ...result, cookie: sessionCookie(token, ttl * 3600) };
}

export function sessionCookie(token, maxAgeSeconds) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSeconds}`;
}

export function clearCookie() {
  return `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

export async function getSession(request) {
  const token = getCookie(request, COOKIE);
  if (!token || token.length > 100) return null;
  const s = await one(
    `SELECT s.role, s.viewer_id, s.admin_fp, v.name AS viewer_name, v.active AS viewer_active
       FROM sessions s LEFT JOIN viewers v ON v.id = s.viewer_id
      WHERE s.id_hash = $1 AND s.expires_at > now()`,
    [sha256(token)],
  );
  if (!s) return null;
  if (s.role === 'admin') {
    if (!adminConfigured() || s.admin_fp !== adminFingerprint()) return null;
    return { role: 'admin', viewerId: null, name: 'Master admin' };
  }
  if (s.role === 'viewer' && s.viewer_id && s.viewer_active) {
    return { role: 'viewer', viewerId: s.viewer_id, name: s.viewer_name };
  }
  return null;
}

export async function logout(request) {
  const token = getCookie(request, COOKIE);
  if (token) await q(`DELETE FROM sessions WHERE id_hash = $1`, [sha256(token)]);
}

// For the built-in security self-check: a short-lived viewer session that is deleted right after.
export async function createTemporarySession(role, viewerId) {
  const token = crypto.randomBytes(32).toString('base64url');
  await q(
    `INSERT INTO sessions (id_hash, role, viewer_id, admin_fp, expires_at)
     VALUES ($1, $2, $3, $4, now() + interval '5 minutes')`,
    [sha256(token), role, viewerId, role === 'admin' ? adminFingerprint() : null],
  );
  return token;
}

export async function deleteSessionToken(token) {
  await q(`DELETE FROM sessions WHERE id_hash = $1`, [sha256(token)]);
}

export async function requireRole(request, ...roles) {
  const s = await getSession(request);
  if (!s) throw new HttpError(401, 'Please log in.');
  if (!roles.includes(s.role)) throw new HttpError(403, 'Your account does not have access to this.');
  return s;
}
