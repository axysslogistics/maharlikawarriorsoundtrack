// Master admin only: security self-check against the real deployed server code.
// Creates a temporary viewer account + session, tries every owner action with it and with
// no login at all, checks the viewer gets only the read-only sales page (same numbers as the
// owner, no buyer details, no edit controls), checks the 15-minute inactivity sign-out and that
// Log out ends every device, checks that private files
// cannot be fetched without a signed link or a paid purchase, then deletes everything it made.
import crypto from 'node:crypto';
import { adminPost } from '../../lib/route.js';
import { json, originOf, getCookie } from '../../lib/http.js';
import { q, one } from '../../lib/db.js';
import { COOKIE, createTemporarySession, deleteSessionToken, hashPassword } from '../../lib/auth.js';
import { tokenFor } from '../../lib/orders.js';
import { objectUrlUnsigned, storageConfigured } from '../../lib/storage.js';
import * as songs from './songs.js';
import * as sales from './sales.js';
import * as users from './users.js';
import * as app from './app.js';
import * as self from './selfcheck.js';
import * as viewerApp from '../viewer/app.js';
import * as viewerSales from '../viewer/sales.js';
import { salesSummary } from '../../lib/sales.js';
import * as catalog from '../catalog.js';
import * as purchaseView from '../purchase/view.js';
import * as purchaseLink from '../purchase/link.js';
import * as authSession from '../auth/session.js';
import * as authLogout from '../auth/logout.js';
import * as authMe from '../auth/me.js';

export const POST = adminPost(async (request) => {
  const origin = originOf(request);
  const results = [];
  const add = (name, pass, detail) => results.push({ name, pass: Boolean(pass), detail });

  const mk = (path, method, cookie, body) =>
    new Request(origin + path, {
      method,
      headers: {
        origin,
        host: new URL(origin).host,
        'x-forwarded-host': new URL(origin).host,
        'x-forwarded-proto': new URL(origin).protocol.replace(':', ''),
        ...(cookie ? { cookie: `${COOKIE}=${cookie}` } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });

  const firstSong = await one(`SELECT id FROM songs ORDER BY id LIMIT 1`);
  const sid = firstSong ? firstSong.id : 1;
  const before = await one(`SELECT title, removed, position FROM songs WHERE id = $1`, [sid]);
  const OWNER = [
    ['Admin page', '/api/admin/app', 'GET', app.GET],
    ['Songs list', '/api/admin/songs', 'GET', songs.GET],
    ['Add a song slot', '/api/admin/songs', 'POST', songs.POST, { action: 'create' }],
    ['Rename a song', '/api/admin/songs', 'POST', songs.POST, { action: 'update', id: sid, title: 'CHANGED BY VIEWER' }],
    ['Reorder songs', '/api/admin/songs', 'POST', songs.POST, { action: 'reorder', ids: [] }],
    ['Remove a song', '/api/admin/songs', 'POST', songs.POST, { action: 'remove', id: sid }],
    ['Get an upload link', '/api/admin/songs', 'POST', songs.POST, { action: 'upload-url', id: sid, kind: 'mastered' }],
    ['Get a private file link', '/api/admin/songs', 'POST', songs.POST, { action: 'file-url', id: sid, kind: 'mastered' }],
    ['Delete a sample', '/api/admin/songs', 'POST', songs.POST, { action: 'delete-sample', id: sid }],
    ['Delete a private song file', '/api/admin/songs', 'POST', songs.POST, { action: 'delete-file', id: sid, kind: 'interlude' }],
    ['Save an uploaded file', '/api/admin/songs', 'POST', songs.POST, { action: 'upload-done', id: sid, kind: 'mastered', key: 'x' }],
    ['Album zip plan', '/api/admin/songs', 'POST', songs.POST, { action: 'album-plan' }],
    ['Save the album zip', '/api/admin/songs', 'POST', songs.POST, { action: 'album-done', key: 'x', sig: 'x' }],
    ['Sales and revenue', '/api/admin/sales', 'GET', sales.GET],
    ['Create a test purchase', '/api/admin/sales', 'POST', sales.POST, { action: 'test-purchase', cart: ['album'], email: 'x@example.com' }],
    ['Clear test purchases', '/api/admin/sales', 'POST', sales.POST, { action: 'clear-tests' }],
    ['Resend a buyer email', '/api/admin/sales', 'POST', sales.POST, { action: 'resend-email', orderId: 0 }],
    ['Open a buyer download page', '/api/admin/sales', 'POST', sales.POST, { action: 'open-link', orderId: 0 }],
    ['User list', '/api/admin/users', 'GET', users.GET],
    ['Create a user', '/api/admin/users', 'POST', users.POST, { action: 'create', name: 'x', username: 'xx-viewer', password: 'xxxxxxxxxxxx' }],
    ['Turn a user on or off', '/api/admin/users', 'POST', users.POST, { action: 'set-active', id: 0, active: true }],
    ['Change a user password', '/api/admin/users', 'POST', users.POST, { action: 'reset-password', id: 0, password: 'xxxxxxxxxxxx' }],
    ['Delete a user', '/api/admin/users', 'POST', users.POST, { action: 'delete', id: 0 }],
    ['Run the security check', '/api/admin/selfcheck', 'POST', self.POST, {}],
  ];

  // Temporary viewer account and session (deleted at the end).
  const uname = `selfcheck-${crypto.randomBytes(4).toString('hex')}`;
  const v = await one(
    `INSERT INTO viewers (name, username, pass_hash) VALUES ('Security check (temporary)', $1, $2) RETURNING id`,
    [uname, await hashPassword(crypto.randomBytes(24).toString('hex'))],
  );
  const viewerToken = await createTemporarySession('viewer', v.id);
  const temp = [];
  let pendingOrderId = null;

  try {
    for (const [name, path, method, fn, body] of OWNER) {
      const rv = await fn(mk(path, method, viewerToken, method === 'POST' ? body : undefined));
      add(`Viewer blocked: ${name} (${method} ${path})`, rv.status === 403, `server answered ${rv.status}`);
      const ra = await fn(mk(path, method, null, method === 'POST' ? body : undefined));
      add(`Logged-out visitor blocked: ${name}`, ra.status === 401, `server answered ${ra.status}`);
    }
    const fake = crypto.randomBytes(32).toString('base64url');
    const rf = await songs.GET(mk('/api/admin/songs', 'GET', fake));
    add('Made-up session cookie is refused', rf.status === 401, `server answered ${rf.status}`);

    // Viewer gets the read-only sales page: same numbers as the owner, nothing else.
    const rc = await viewerSales.GET(mk('/api/viewer/sales', 'GET', viewerToken));
    const data = rc.status === 200 ? await rc.json() : null;
    add('Viewer can open the read-only sales numbers', rc.status === 200, `server answered ${rc.status}`);
    const keys = (o) => Object.keys(o || {}).sort().join(',');
    const shapeOk = data && keys(data) === 'albums,singles,songs,split,total' &&
      keys(data.total) === 'grossCents,orders' && keys(data.albums) === 'downloads,revenueCents,sold' &&
      keys(data.singles) === 'revenueCents,sold' && keys(data.split) === 'crownluv,fees,g3k,gross,selah' &&
      data.songs.every((r) => keys(r) === 'downloads,removed,revenueCents,singles,title');
    add('Viewer data is the sales summary only (totals, split, per song, album)', shapeOk, data ? `fields: ${keys(data)}` : '');
    // Song titles are left out of this scan: they are chosen by the owner and could contain any word.
    const text = data ? JSON.stringify({ ...data, songs: data.songs.map((r) => ({ ...r, title: '' })) }) : '';
    add('Viewer data has no buyer emails or names, order details, file links or payment details', !/@|email|buyer|"ref"|order_id|songs\/|album\/|cloudflarestorage|clover|merchant|token|secret|key/i.test(text), '');
    const ownerToken = getCookie(request, COOKIE);
    const ro = await sales.GET(mk('/api/admin/sales', 'GET', ownerToken));
    const owner = ro.status === 200 ? await ro.json() : null;
    const pick = (x) => x && JSON.stringify({ total: x.total, albums: x.albums, singles: x.singles, split: x.split, songs: x.songs });
    add('Viewer sees the same numbers as the owner Sales page', owner && pick(owner) === pick(data), owner ? '' : `owner page answered ${ro.status}`);
    add('Viewer numbers match a fresh calculation', pick(await salesSummary({ includeTest: false })) === pick(data), '');
    add('The viewer sales address accepts reading only (no write actions exist)', typeof viewerSales.POST === 'undefined' && typeof viewerApp.POST === 'undefined', '');
    const rva = await viewerApp.GET(mk('/api/viewer/app', 'GET', viewerToken));
    const vhtml = rva.status === 200 ? await rva.text() : '';
    add('Viewer page loads', rva.status === 200, `server answered ${rva.status}`);
    add('Viewer page has no edit controls, uploads or admin calls', !/\/api\/admin|<input|<textarea|<select|<form|contenteditable|type="file"|upload/i.test(vhtml), '');
    add('Viewer page has no Songs, Users or Security check tabs', !/data-tab|Security check|tab-songs|tab-users/i.test(vhtml), '');
    const rvn = await viewerSales.GET(mk('/api/viewer/sales', 'GET', null));
    add('Logged-out visitor blocked: viewer sales numbers', rvn.status === 401, `server answered ${rvn.status}`);
    const rvp = await viewerApp.GET(mk('/api/viewer/app', 'GET', null));
    add('Logged-out visitor blocked: viewer page', rvp.status === 401, `server answered ${rvp.status}`);

    // 15-minute inactivity sign-out, tested on the temporary viewer's login (clock moved back in the database).
    const vlogin = `viewer:${v.id}`;
    const ageLogin = (min) => q(`UPDATE login_state SET last_active = now() - ($2 || ' minutes')::interval WHERE login = $1`, [vlogin, String(min)]);
    const canRead = async (tok) => (await viewerSales.GET(mk('/api/viewer/sales', 'GET', tok))).status === 200;
    const tabB = await createTemporarySession('viewer', v.id);
    temp.push(tabB);
    await ageLogin(14);
    const ping = await authSession.POST(mk('/api/auth/session', 'POST', viewerToken, { activity: true, idleSec: 0 }));
    const pingData = ping.status === 200 ? await ping.json() : {};
    add('Activity in one tab resets the 15 minutes for the whole login', ping.status === 200 && pingData.idleLeftSec > 880, `seconds left: ${pingData.idleLeftSec}`);
    add('Activity in one tab keeps another device signed in', await canRead(tabB), '');
    await ageLogin(14);
    const quiet = await authSession.POST(mk('/api/auth/session', 'POST', tabB, { activity: false }));
    const quietData = quiet.status === 200 ? await quiet.json() : {};
    add('Background checks without clicks do not extend the time', quiet.status === 200 && quietData.idleLeftSec <= 61, `seconds left: ${quietData.idleLeftSec}`);
    await ageLogin(16);
    const idleR = await viewerSales.GET(mk('/api/viewer/sales', 'GET', viewerToken));
    const idleD = await idleR.json().catch(() => ({}));
    add('After 15 minutes idle the server refuses the session', idleR.status === 401 && idleD.reason === 'idle', `server answered ${idleR.status}`);
    add('Every other device of that login is signed out at the same time', !(await canRead(tabB)), '');
    const me = await authMe.GET(mk('/api/auth/me', 'GET', tabB));
    const meD = await me.json().catch(() => ({}));
    add('The sign-in page is told to show the inactivity message', me.status === 401 && meD.reason === 'idle', '');
    const tabC = await createTemporarySession('viewer', v.id);
    temp.push(tabC);
    add('Signing in again does not revive a saved old cookie', (await canRead(tabC)) && !(await canRead(viewerToken)) && !(await canRead(tabB)), '');
    const tabD = await createTemporarySession('viewer', v.id);
    temp.push(tabD);
    const lo = await authLogout.POST(mk('/api/auth/logout', 'POST', tabC, {}));
    add('Log out ends the login on every device and tab', lo.status === 200 && !(await canRead(tabC)) && !(await canRead(tabD)), '');

    // Public catalog never exposes private files.
    const rcat = await catalog.GET(mk('/api/catalog', 'GET', null));
    const ctext = await rcat.text();
    add('Public song list contains no private file locations', !/(interlude|mastered)-|r2\.cloudflarestorage|album\/album-/i.test(ctext), '');

    // Private files cannot be fetched directly from storage without a signature.
    const priv = await one(`SELECT mastered_key AS k FROM songs WHERE mastered_key IS NOT NULL UNION ALL
                             SELECT interlude_key FROM songs WHERE interlude_key IS NOT NULL LIMIT 1`);
    if (priv && storageConfigured()) {
      const r = await fetch(objectUrlUnsigned(priv.k), { method: 'GET', redirect: 'manual' });
      add('A private song file cannot be downloaded from storage without a signed link', r.status >= 400, `storage answered ${r.status}`);
    } else {
      add('A private song file cannot be downloaded from storage without a signed link', true, 'skipped: no mastered or interlude file uploaded yet');
    }

    // Unpaid order: downloads stay locked.
    const ref = crypto.randomBytes(18).toString('base64url');
    const o = await one(
      `INSERT INTO orders (ref, email, provider, is_test, gross_cents) VALUES ($1, 'selfcheck@example.com', 'test', true, 99) RETURNING id`,
      [ref],
    );
    pendingOrderId = o.id;
    await q(`INSERT INTO order_songs (order_id, song_id, position) VALUES ($1, $2, 1)`, [o.id, sid]);
    const token = tokenFor(ref);
    const rl = await purchaseLink.POST(mk('/api/purchase/link', 'POST', null, { token, songId: sid, track: 2 }));
    add('Unpaid order cannot get a download link', rl.status === 402, `server answered ${rl.status}`);
    const rvw = await purchaseView.POST(mk('/api/purchase/view', 'POST', null, { token }));
    const vw = await rvw.json();
    add('Unpaid order page shows no files', vw.status === 'pending' && !vw.items, `status: ${vw.status}`);
    const forged = `${ref}.${crypto.randomBytes(24).toString('base64url').slice(0, 32)}`;
    const rfg = await purchaseLink.POST(mk('/api/purchase/link', 'POST', null, { token: forged, songId: sid, track: 2 }));
    add('Forged download link is refused', rfg.status === 404, `server answered ${rfg.status}`);
    const rx = await purchaseLink.POST(
      new Request(origin + '/api/purchase/link', {
        method: 'POST',
        headers: { origin: 'https://evil.example', 'content-type': 'application/json', host: new URL(origin).host },
        body: JSON.stringify({ token, songId: sid, track: 2 }),
      }),
    );
    add('Requests from other websites are refused', rx.status === 403, `server answered ${rx.status}`);
  } finally {
    if (pendingOrderId) await q(`DELETE FROM orders WHERE id = $1`, [pendingOrderId]);
    await deleteSessionToken(viewerToken);
    for (const tok of temp) await deleteSessionToken(tok);
    await q(`DELETE FROM login_state WHERE login = $1`, [`viewer:${v.id}`]);
    await q(`DELETE FROM viewers WHERE id = $1`, [v.id]);
  }

  const after = await one(`SELECT title, removed, position FROM songs WHERE id = $1`, [sid]);
  add('Nothing was changed by the blocked attempts', JSON.stringify(before) === JSON.stringify(after), '');

  return json({ passed: results.every((r) => r.pass), results, ranAt: new Date().toISOString() });
});
