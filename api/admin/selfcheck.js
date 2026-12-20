// Master admin only: security self-check against the real deployed server code.
// Creates a temporary viewer account + session, tries every owner action with it and with
// no login at all, checks the viewer page shows counts only, checks that private files
// cannot be fetched without a signed link or a paid purchase, then deletes everything it made.
import crypto from 'node:crypto';
import { adminPost } from '../../lib/route.js';
import { json, originOf } from '../../lib/http.js';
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
import * as viewerCounts from '../viewer/counts.js';
import * as catalog from '../catalog.js';
import * as purchaseView from '../purchase/view.js';
import * as purchaseLink from '../purchase/link.js';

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
    ['Album zip plan', '/api/admin/songs', 'POST', songs.POST, { action: 'album-plan' }],
    ['Sales and revenue', '/api/admin/sales', 'GET', sales.GET],
    ['Create a test purchase', '/api/admin/sales', 'POST', sales.POST, { action: 'test-purchase', cart: ['album'], email: 'x@example.com' }],
    ['Clear test purchases', '/api/admin/sales', 'POST', sales.POST, { action: 'clear-tests' }],
    ['User list', '/api/admin/users', 'GET', users.GET],
    ['Create a user', '/api/admin/users', 'POST', users.POST, { action: 'create', name: 'x', username: 'xx-viewer', password: 'xxxxxxxxxxxx' }],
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

    // Viewer sees counts only.
    const rc = await viewerCounts.GET(mk('/api/viewer/counts', 'GET', viewerToken));
    const data = rc.status === 200 ? await rc.json() : null;
    const topOk = data && Object.keys(data).sort().join(',') === 'albums,songs';
    const rowsOk = data && data.songs.every((r) => Object.keys(r).sort().join(',') === 'singles,title');
    add('Viewer can open their counts page', rc.status === 200, `server answered ${rc.status}`);
    add('Viewer data is counts only (song title, singles sold, albums sold)', topOk && rowsOk, data ? `fields: ${Object.keys(data).join(', ')}` : '');
    const text = data ? JSON.stringify(data) : '';
    add('Viewer data has no dollar amounts, emails or file links', !/[$@]|cents|price|revenue|songs\//i.test(text), '');
    const rva = await viewerApp.GET(mk('/api/viewer/app', 'GET', viewerToken));
    const vhtml = rva.status === 200 ? await rva.text() : '';
    add('Viewer page loads', rva.status === 200, `server answered ${rva.status}`);
    add('Viewer page has no edit controls or admin calls', !/\/api\/admin|<input|<textarea|<select|contenteditable/i.test(vhtml), '');
    const rvn = await viewerCounts.GET(mk('/api/viewer/counts', 'GET', null));
    add('Logged-out visitor blocked: viewer counts', rvn.status === 401, `server answered ${rvn.status}`);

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
    await q(`DELETE FROM viewers WHERE id = $1`, [v.id]);
  }

  const after = await one(`SELECT title, removed, position FROM songs WHERE id = $1`, [sid]);
  add('Nothing was changed by the blocked attempts', JSON.stringify(before) === JSON.stringify(after), '');

  return json({ passed: results.every((r) => r.pass), results, ranAt: new Date().toISOString() });
});
