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

// Inactivity limit, enforced here on the server for every login (owner and viewers).
// A "login" is the account: the owner, or one viewer. Each device or browser that signs in gets its
// own session, and all sessions of one login share one activity clock (login_state.last_active)
// and one generation number (login_state.epoch). A session works only while its epoch matches.
// After IDLE_MIN minutes with no activity in any tab, or on Log out, the epoch moves on, which ends
// every session of that login on every device at once. An old cookie can never come back to life.
export const IDLE_MIN = 15;
const IDLE = `interval '${IDLE_MIN} minutes'`;
const loginKey = (role, viewerId) => (role === 'admin' ? 'admin' : `viewer:${viewerId}`);

// Starts (or joins) the login's signed-in period and returns the epoch for a new session.
// If the login had gone idle, or was logged out, a new epoch begins, so old sessions stay dead.
async function beginLoginPeriod(key) {
  const r = await one(
    `INSERT INTO login_state (login, epoch, last_active, ended_reason) VALUES ($1, 1, now(), NULL)
     ON CONFLICT (login) DO UPDATE SET
       epoch = CASE WHEN login_state.ended_reason IS NOT NULL OR login_state.last_active < now() - ${IDLE}
                    THEN login_state.epoch + 1 ELSE login_state.epoch END,
       last_active = now(), ended_reason = NULL
     RETURNING epoch`,
    [key],
  );
  return r.epoch;
}

// Ends every session of a login, everywhere. reason: 'idle' | 'logout' | 'off'.
// Moving the epoch on is what ends them; the rows stay until they expire so tabs learn the reason.
export async function endLogin(key, reason) {
  await q(`UPDATE login_state SET epoch = epoch + 1, ended_reason = $2 WHERE login = $1`, [key, reason]);
}
export const endViewerLogins = (viewerId, reason = 'off') => endLogin(loginKey('viewer', viewerId), reason);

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
  const key = loginKey(result.role, result.viewerId);
  const epoch = await beginLoginPeriod(key);
  await q(
    `INSERT INTO sessions (id_hash, role, viewer_id, admin_fp, expires_at, login, epoch)
     VALUES ($1, $2, $3, $4, now() + ($5 || ' hours')::interval, $6, $7)`,
    [sha256(token), result.role, result.viewerId, result.role === 'admin' ? adminFingerprint() : null, String(ttl), key, epoch],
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

// Checks the session cookie. Returns { session, reason, idleLeftSec }:
//   session      the signed-in person, or null
//   reason       why there is no session: 'none' | 'idle' | 'logout' | 'off' | 'ended'
//   idleLeftSec  seconds until the inactivity sign-out (when signed in)
// With activity: true this request counts as activity (a click, key, scroll or page load reported by
// the page, or an upload still running); idleSec says how long ago the person's last input was.
export async function checkSession(request, { activity = false, idleSec = 0 } = {}) {
  const token = getCookie(request, COOKIE);
  if (!token || token.length > 100) return { session: null, reason: 'none' };
  const s = await one(
    `SELECT s.role, s.viewer_id, s.admin_fp, s.login, s.epoch, v.name AS viewer_name, v.active AS viewer_active,
            ls.epoch AS current_epoch, ls.ended_reason,
            (ls.last_active < now() - ${IDLE}) AS idle,
            EXTRACT(EPOCH FROM (ls.last_active + ${IDLE} - now()))::float AS left_sec
       FROM sessions s
       LEFT JOIN viewers v ON v.id = s.viewer_id
       LEFT JOIN login_state ls ON ls.login = s.login
      WHERE s.id_hash = $1 AND s.expires_at > now()`,
    [sha256(token)],
  );
  if (!s || !s.login || s.current_epoch == null) return { session: null, reason: 'ended' };
  if (s.epoch !== s.current_epoch) return { session: null, reason: s.ended_reason || 'ended' };
  if (s.idle) {
    // Time is up: end this login everywhere (only the first request to notice does the update).
    // The ended sessions are kept until they expire so every tab can be told why it was signed out;
    // they can never work again because their epoch no longer matches.
    await q(
      `UPDATE login_state SET epoch = epoch + 1, ended_reason = 'idle'
        WHERE login = $1 AND epoch = $2 AND last_active < now() - ${IDLE}`,
      [s.login, s.epoch],
    );
    return { session: null, reason: 'idle' };
  }
  let session = null;
  if (s.role === 'admin') {
    if (adminConfigured() && s.admin_fp === adminFingerprint()) session = { role: 'admin', viewerId: null, name: 'Master admin' };
  } else if (s.role === 'viewer' && s.viewer_id && s.viewer_active) {
    session = { role: 'viewer', viewerId: s.viewer_id, name: s.viewer_name };
  }
  if (!session) return { session: null, reason: s.role === 'viewer' ? 'off' : 'ended' };
  let left = Math.max(0, Number(s.left_sec) || 0);
  if (activity) {
    const ago = Math.min(60, Math.max(0, Math.round(Number(idleSec) || 0)));
    const r = await one(
      `UPDATE login_state SET last_active = GREATEST(last_active, now() - ($2 || ' seconds')::interval)
        WHERE login = $1 AND epoch = $3
        RETURNING EXTRACT(EPOCH FROM (last_active + ${IDLE} - now()))::float AS left_sec`,
      [s.login, String(ago), s.epoch],
    );
    if (r) left = Math.max(0, Number(r.left_sec) || 0);
  }
  return { session, reason: null, idleLeftSec: Math.round(left) };
}

export async function getSession(request, opts) {
  return (await checkSession(request, opts)).session;
}

// Log out = sign this login out on every device and tab, not only this one.
export async function logout(request) {
  const token = getCookie(request, COOKIE);
  if (!token) return;
  const s = await one(`SELECT login FROM sessions WHERE id_hash = $1`, [sha256(token)]);
  if (s && s.login) await endLogin(s.login, 'logout');
  else await q(`DELETE FROM sessions WHERE id_hash = $1`, [sha256(token)]);
}

// For the built-in security self-check: a short-lived viewer session that is deleted right after.
export async function createTemporarySession(role, viewerId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const key = loginKey(role, viewerId);
  const epoch = await beginLoginPeriod(key);
  await q(
    `INSERT INTO sessions (id_hash, role, viewer_id, admin_fp, expires_at, login, epoch)
     VALUES ($1, $2, $3, $4, now() + interval '5 minutes', $5, $6)`,
    [sha256(token), role, viewerId, role === 'admin' ? adminFingerprint() : null, key, epoch],
  );
  return token;
}

export async function deleteSessionToken(token) {
  await q(`DELETE FROM sessions WHERE id_hash = $1`, [sha256(token)]);
}

export async function requireRole(request, ...roles) {
  const { session: s, reason } = await checkSession(request);
  if (!s) throw new HttpError(401, reason === 'idle' ? 'You were signed out after 15 minutes of inactivity.' : 'Please log in.', { reason });
  if (!roles.includes(s.role)) throw new HttpError(403, 'Your account does not have access to this.');
  return s;
}
