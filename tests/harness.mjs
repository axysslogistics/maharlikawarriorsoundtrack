// Test harness: runs the real route code against an in-memory Postgres (PGlite),
// a fake private file store and a fake email sender. Used by tests/run.mjs and tests/dev-server.mjs.
import crypto from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { setDbAdapter } from '../lib/db.js';
import { setStorageMock } from '../lib/storage.js';
import { setEmailMock } from '../lib/email.js';
import { hashPassword } from '../lib/auth.js';

export const ROUTES = {
  '/api/catalog': '../api/catalog.js',
  '/api/sample': '../api/sample.js',
  '/api/checkout': '../api/checkout.js',
  '/api/payments/webhook': '../api/payments/webhook.js',
  '/api/purchase/view': '../api/purchase/view.js',
  '/api/purchase/link': '../api/purchase/link.js',
  '/api/auth/login': '../api/auth/login.js',
  '/api/auth/logout': '../api/auth/logout.js',
  '/api/auth/me': '../api/auth/me.js',
  '/api/auth/session': '../api/auth/session.js',
  '/api/admin/app': '../api/admin/app.js',
  '/api/admin/songs': '../api/admin/songs.js',
  '/api/admin/sales': '../api/admin/sales.js',
  '/api/admin/users': '../api/admin/users.js',
  '/api/admin/selfcheck': '../api/admin/selfcheck.js',
  '/api/viewer/app': '../api/viewer/app.js',
  '/api/viewer/sales': '../api/viewer/sales.js',
};

export async function setup({ s3Base = 'http://fake-s3.local/_s3' } = {}) {
  const pg = new PGlite();
  setDbAdapter({
    query: async (t, p = []) => (await pg.query(t, p)).rows,
    transaction: async (list) =>
      pg.transaction(async (tx) => {
        const out = [];
        for (const [t, p] of list) out.push((await tx.query(t, p || [])).rows);
        return out;
      }),
  });

  // Fake private storage: signed URLs carry an HMAC and an expiry, like the real thing.
  const store = new Map();
  const s3Secret = crypto.randomBytes(16).toString('hex');
  const sign = (method, key, exp) => crypto.createHmac('sha256', s3Secret).update(`${method}|${key}|${exp}`).digest('hex');
  const mk = (method, key, expires, extra = '') => {
    const exp = Math.floor(Date.now() / 1000) + expires;
    return `${s3Base}/${key.split('/').map(encodeURIComponent).join('/')}?m=${method}&exp=${exp}&sig=${sign(method, key, exp)}${extra}`;
  };
  const storage = {
    store,
    unsignedUrl: (key) => `${s3Base}/${key}`,
    signedGet: (key, { expires, filename }) => mk('GET', key, expires, filename ? `&fn=${encodeURIComponent(filename)}` : ''),
    signedPut: (key, { expires }) => mk('PUT', key, expires),
    head: (key) => (store.has(key) ? { size: store.get(key).length } : null),
    del: (key) => { store.delete(key); },
    verify: (method, key, exp, sig) => Number(exp) >= Math.floor(Date.now() / 1000) && sig === sign(method, key, exp),
  };
  setStorageMock(storage);

  const outbox = [];
  setEmailMock({ send: async (m) => { outbox.push(m); return { ok: true }; } });

  const adminPassword = crypto.randomBytes(12).toString('base64url');
  process.env.ADMIN_USERNAME = 'owner';
  process.env.ADMIN_PASSWORD_HASH = await hashPassword(adminPassword);
  process.env.DOWNLOAD_LINK_SECRET = crypto.randomBytes(40).toString('base64url');
  delete process.env.PAYMENTS_PROVIDER;
  delete process.env.SITE_URL;

  const mods = {};
  for (const [p, f] of Object.entries(ROUTES)) mods[p] = await import(new URL(f, import.meta.url));
  return { pg, storage, outbox, adminPassword, mods };
}

export function makeCaller(mods, origin = 'https://test.local') {
  const host = new URL(origin).host;
  return async function call(method, path, { body, cookie, noOrigin, originOverride, headers = {}, raw } = {}) {
    const u = new URL(origin + path);
    const mod = mods[u.pathname];
    if (!mod || !mod[method]) return { status: 405, headers: new Headers(), json: {}, text: '' };
    const h = { host, 'x-forwarded-host': host, 'x-forwarded-proto': u.protocol.replace(':', ''), 'x-forwarded-for': '203.0.113.9', ...headers };
    if (!noOrigin && method !== 'GET') h.origin = originOverride || origin;
    if (cookie) h.cookie = cookie;
    if (body !== undefined && raw === undefined) h['content-type'] = 'application/json';
    const req = new Request(u, { method, headers: h, body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined });
    const res = await mod[method](req);
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, headers: res.headers, json, text };
  };
}

export function cookieFrom(res) {
  const sc = res.headers.get('set-cookie') || '';
  return sc.split(';')[0];
}
