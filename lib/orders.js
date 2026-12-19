// Orders, download tokens and fulfilment.
//
// An order only becomes "paid" (and its downloads unlock) through markPaid(), which is
// called only by (a) a payment provider webhook whose signature the server verified, or
// (b) the master admin's test-purchase button. Nothing the buyer's browser says can unlock it.
import crypto from 'node:crypto';
import { q, one, tx } from './db.js';
import { HttpError } from './http.js';
import { storeSongs, isSellable, albumInfo, SONG_PRICE_CENTS, ALBUM_PRICE_CENTS } from './catalog.js';
import { sendEmail, downloadEmail } from './email.js';

function linkSecret() {
  const s = process.env.DOWNLOAD_LINK_SECRET;
  if (!s || s.length < 32) throw new HttpError(503, 'Download links are not set up yet (DOWNLOAD_LINK_SECRET).');
  return s;
}

// The personal download link is the order reference plus a signature only the server can make.
export function tokenFor(ref) {
  const mac = crypto.createHmac('sha256', linkSecret()).update(`dl:${ref}`).digest('base64url').slice(0, 32);
  return `${ref}.${mac}`;
}

export async function orderFromToken(token) {
  const t = String(token || '');
  const m = /^([A-Za-z0-9_-]{16,40})\.([A-Za-z0-9_-]{32})$/.exec(t);
  if (!m) return null;
  const expected = tokenFor(m[1]);
  const a = Buffer.from(expected);
  const b = Buffer.from(t);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return one(`SELECT * FROM orders WHERE ref = $1`, [m[1]]);
}

export function siteUrl(request) {
  if (process.env.SITE_URL) return process.env.SITE_URL.replace(/\/$/, '');
  if (request) {
    const u = new URL(request.url);
    const host = request.headers.get('x-forwarded-host') || request.headers.get('host') || u.host;
    const proto = request.headers.get('x-forwarded-proto') || u.protocol.replace(':', '');
    return `${proto}://${host}`;
  }
  if (process.env.VERCEL_ENV === 'production') return 'https://maharlikawarriorsoundtrack.com';
  if (process.env.VERCEL_BRANCH_URL) return `https://${process.env.VERCEL_BRANCH_URL}`;
  return 'https://maharlikawarriorsoundtrack.com';
}

export const downloadLink = (base, ref) => `${base}/download#${tokenFor(ref)}`;

const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[A-Za-z]{2,}$/;
export function cleanEmail(e) {
  const v = String(e || '').trim().toLowerCase();
  if (v.length > 200 || !EMAIL_RE.test(v)) throw new HttpError(400, 'Please enter a valid email address.');
  return v;
}

// Prices always come from the server, never from the browser.
export async function priceCart(cartIds) {
  if (!Array.isArray(cartIds) || cartIds.length === 0) throw new HttpError(400, 'Your cart is empty.');
  if (cartIds.length > 50) throw new HttpError(400, 'Too many items.');
  const visible = await storeSongs();
  const ids = [...new Set(cartIds.map(String))];
  if (ids.includes('album')) {
    const album = albumInfo(visible);
    if (!album.sellable) throw new HttpError(409, 'The full album is coming soon.');
    return {
      items: [{ kind: 'album', songId: null, priceCents: ALBUM_PRICE_CENTS }],
      songs: visible.map((s, i) => ({ songId: s.id, position: i + 1 })),
      gross: ALBUM_PRICE_CENTS,
      label: `Full album (${visible.length} songs)`,
      lineItems: [{ name: `The Maharlika Warrior Soundtrack - Full album (${visible.length} songs)`, priceCents: ALBUM_PRICE_CENTS }],
    };
  }
  const items = [];
  const songs = [];
  for (const id of ids) {
    const m = /^t(\d{1,6})$/.exec(id);
    const idx = m ? visible.findIndex((s) => s.id === Number(m[1])) : -1;
    const s = idx >= 0 ? visible[idx] : null;
    if (!s || !isSellable(s)) throw new HttpError(409, 'One of the songs in your cart is not available yet.');
    items.push({ kind: 'song', songId: s.id, priceCents: SONG_PRICE_CENTS, title: s.title });
    songs.push({ songId: s.id, position: idx + 1 });
  }
  return {
    items,
    songs,
    gross: items.length * SONG_PRICE_CENTS,
    label: items.map((i) => i.title).join(', '),
    lineItems: items.map((i) => ({ name: i.title, priceCents: SONG_PRICE_CENTS })),
  };
}

export async function createOrder({ priced, email, provider, isTest }) {
  const ref = crypto.randomBytes(18).toString('base64url');
  const o = await one(
    `INSERT INTO orders (ref, email, provider, is_test, gross_cents) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [ref, email, provider, Boolean(isTest), priced.gross],
  );
  const list = [];
  for (const it of priced.items) {
    list.push([`INSERT INTO order_items (order_id, kind, song_id, price_cents) VALUES ($1, $2, $3, $4)`, [o.id, it.kind, it.songId, it.priceCents]]);
  }
  for (const s of priced.songs) {
    list.push([`INSERT INTO order_songs (order_id, song_id, position) VALUES ($1, $2, $3)`, [o.id, s.songId, s.position]]);
  }
  try {
    await tx(list);
  } catch (e) {
    await q(`DELETE FROM orders WHERE id = $1`, [o.id]);
    throw e;
  }
  return o;
}

export async function orderLabel(orderId) {
  const items = await q(
    `SELECT oi.kind, s.title FROM order_items oi LEFT JOIN songs s ON s.id = oi.song_id WHERE oi.order_id = $1 ORDER BY oi.id`,
    [orderId],
  );
  if (items.some((i) => i.kind === 'album')) {
    const n = await one(`SELECT count(*)::int AS n FROM order_songs WHERE order_id = $1`, [orderId]);
    return `Full album (${n.n} songs)`;
  }
  return items.map((i) => i.title).join(', ');
}

// Idempotent: a provider may send the same webhook more than once.
export async function markPaid(orderId, providerRef, baseUrl) {
  const o = await one(
    `UPDATE orders SET status = 'paid', paid_at = now(), provider_ref = COALESCE($2, provider_ref)
      WHERE id = $1 AND status = 'pending' RETURNING *`,
    [orderId, providerRef || null],
  );
  if (!o) return { alreadyDone: true };
  return { order: o, email: await sendOrderEmail(o, baseUrl) };
}

export async function sendOrderEmail(o, baseUrl) {
  const label = await orderLabel(o.id);
  const msg = downloadEmail({ link: downloadLink(baseUrl || siteUrl(), o.ref), itemsText: label, isTest: o.is_test });
  let r;
  try {
    r = await sendEmail({ to: o.email, ...msg });
  } catch (e) {
    r = { error: `Email failed: ${e.message}` };
  }
  if (r && r.ok) await q(`UPDATE orders SET emailed_at = now(), email_error = NULL WHERE id = $1`, [o.id]);
  else await q(`UPDATE orders SET email_error = $2 WHERE id = $1`, [o.id, (r && (r.error || 'not sent')) || 'not sent']);
  return r;
}
