// Automated tests. Run with:  npm test
import crypto from 'node:crypto';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { setup, makeCaller, cookieFrom } from './harness.mjs';
import { render as renderPages } from '../scripts/build-ui.mjs';
import { splitOrder } from '../lib/money.js';
import { q, one } from '../lib/db.js';
import { markPaid } from '../lib/orders.js';

let passed = 0, failed = 0;
const results = [];
function check(name, cond, detail = '') {
  if (cond) passed++; else failed++;
  results.push(`${cond ? 'PASS' : 'FAIL'}  ${name}${!cond && detail ? `  -> ${detail}` : ''}`);
}

const realFetch = globalThis.fetch;
const H = await setup();
const call = makeCaller(H.mods);
// Unsigned requests to the fake store are refused, like a private R2 bucket.
globalThis.fetch = async (url, opt) => {
  const u = String(url);
  if (u.startsWith('http://fake-s3.local/')) return new Response('AccessDenied', { status: 403 });
  return realFetch(url, opt);
};

const fakeUpload = (key, bytes = 1000) => H.storage.store.set(key, Buffer.alloc(bytes, 1));
async function upload(cookie, id, kind, extra = {}) {
  const u = await call('POST', '/api/admin/songs', { cookie, body: { action: 'upload-url', id, kind } });
  fakeUpload(u.json.key);
  return call('POST', '/api/admin/songs', { cookie, body: { action: 'upload-done', id, kind, key: u.json.key, name: `${kind}.mp3`, ...extra } });
}

// ---------- pages bundle ----------
check('lib/ui/pages.js is up to date with lib/ui/*.html', readFileSync(new URL('../lib/ui/pages.js', import.meta.url), 'utf8') === renderPages());

// ---------- show/hide password (eye icon) ----------
{
  const src = readFileSync(new URL('../public/js/pw-toggle.js', import.meta.url), 'utf8');
  const signin = readFileSync(new URL('../public/admin.html', import.meta.url), 'utf8');
  const adminUi = readFileSync(new URL('../lib/ui/admin.html', import.meta.url), 'utf8');
  check('Sign-in page has an eye button inside the password box', /<span class="pw"[^>]*><input id="p"[^>]*type="password"[^>]*><button type="button" data-pw-toggle aria-controls="p" aria-label="Show password" aria-pressed="false"><\/button><\/span>/.test(signin) && signin.includes('<script src="/js/pw-toggle.js"></script>'));
  check('Users tab: "Add a viewer" and "New password" boxes have the eye button', adminUi.includes('aria-controls="pw-new"') && adminUi.includes('aria-controls="pw-reset-${u.id}"') && adminUi.includes('<script src="/js/pw-toggle.js"></script>') && adminUi.includes('window.pwToggle.init(el)'));
  check('Showing a password never saves, logs, sends or puts it in the address', !/localStorage|sessionStorage|indexedDB|cookie|fetch|XMLHttpRequest|sendBeacon|console\.|location|history|\.value/.test(src));
  // Run the real script against a tiny fake page.
  const mk = (tag, attrs = {}) => {
    const el = { tagName: tag, attrs: { ...attrs }, type: attrs.type || '', innerHTML: '', title: '', focused: 0,
      getAttribute(n) { return n in this.attrs ? this.attrs[n] : null; }, setAttribute(n, v) { this.attrs[n] = String(v); if (n === 'type') this.type = v; },
      focus() { this.focused++; }, closest(sel) { return sel === '[data-pw-toggle]' && 'data-pw-toggle' in this.attrs ? this : null; } };
    return el;
  };
  const input = mk('input', { id: 'p', type: 'password' });
  const btn = mk('button', { 'data-pw-toggle': '', 'aria-controls': 'p' });
  const listeners = {};
  const doc = { readyState: 'complete', getElementById: (id) => (id === 'p' ? input : null), querySelectorAll: () => [btn],
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); } };
  const ctx = { document: doc, window: {} };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  const click = (target) => listeners.click.forEach((f) => f({ target, preventDefault() {} }));
  check('Eye button starts hidden with the label "Show password"', input.type === 'password' && btn.getAttribute('aria-label') === 'Show password' && btn.getAttribute('aria-pressed') === 'false' && btn.type === 'button' && btn.innerHTML.includes('<svg'));
  click(btn);
  check('Clicking the eye shows the password as plain text ("Hide password")', input.type === 'text' && btn.getAttribute('aria-label') === 'Hide password' && btn.getAttribute('aria-pressed') === 'true' && input.focused === 1);
  check('While shown, the browser is told not to spell-check or autocorrect it', input.getAttribute('spellcheck') === 'false' && input.getAttribute('autocorrect') === 'off' && input.getAttribute('autocapitalize') === 'none');
  click(btn);
  check('Clicking it again hides it', input.type === 'password' && btn.getAttribute('aria-label') === 'Show password');
  click(btn);
  listeners.submit.forEach((f) => f({ target: { querySelectorAll: () => (btn.getAttribute('aria-pressed') === 'true' ? [btn] : []) } }));
  check('Sending the form hides the password again first', input.type === 'password');
  check('It is a real button (works with Enter/Space and taps) and is big enough to tap', btn.type === 'button' && /\.pw button\{[^}]*width:44px;height:44px/.test(signin) && /\.pw button\{[^}]*width:40px;height:40px/.test(adminUi));
}

// ---------- seed & public catalog ----------
const slots = await q(`SELECT * FROM songs ORDER BY id`);
check('17 song slots created', slots.length === 17, slots.length);
check('Slots 1-12 have unmastered placeholder clips', slots.slice(0, 12).every((s) => s.placeholder_key.startsWith('static:audio/') && s.placeholder_unmastered));
check('Slots 13-17 are empty', slots.slice(12).every((s) => !s.placeholder_key && !s.sample_key));

let cat = await call('GET', '/api/catalog');
check('Catalog lists the 12 songs with clips', cat.status === 200 && cat.json.songs.length === 12, JSON.stringify(cat.json).slice(0, 200));
check('Nothing is buyable yet (placeholders only)', cat.json.songs.every((s) => !s.sellable) && !cat.json.album.sellable);
check('Album count and separately price match songs showing', cat.json.album.count === 12 && cat.json.album.separatelyCents === 12 * 99);
check('Public checkout is off', cat.json.checkoutActive === false);
let smp = await call('GET', '/api/sample?id=1');
check('Sample for slot 1 plays the existing placeholder clip', smp.status === 302 && smp.headers.get('location') === '/audio/traffik-n-sex-preview.mp3', smp.headers.get('location'));
check('Empty slot 13 has no public sample', (await call('GET', '/api/sample?id=13')).status === 404);
let co = await call('POST', '/api/checkout', { body: { cart: ['t1'], email: 'a@b.co' } });
check('Checkout keeps its "not active yet" message', co.status === 503 && /not active|bank payment setup/i.test(co.json.error), co.text);

// ---------- logins ----------
check('Login without an Origin header is refused', (await call('POST', '/api/auth/login', { noOrigin: true, body: { username: 'owner', password: H.adminPassword } })).status === 403);
check('Wrong admin password is refused', (await call('POST', '/api/auth/login', { body: { username: 'owner', password: 'wrong-password' } })).status === 401);
let lr = await call('POST', '/api/auth/login', { body: { username: 'owner', password: H.adminPassword } });
const admin = cookieFrom(lr);
const sc = lr.headers.get('set-cookie') || '';
check('Admin can log in', lr.status === 200 && lr.json.role === 'admin');
check('Session cookie is HttpOnly, Secure, SameSite=Strict, __Host-', /HttpOnly/.test(sc) && /Secure/.test(sc) && /SameSite=Strict/.test(sc) && sc.startsWith('__Host-'));
check('API responses tell search engines not to index', /noindex/.test(lr.headers.get('x-robots-tag') || ''));
check('Admin page is served to the admin', (await call('GET', '/api/admin/app', { cookie: admin })).status === 200);
check('Admin page is refused when logged out', (await call('GET', '/api/admin/app')).status === 401);

// ---------- viewers ----------
const vpass = crypto.randomBytes(9).toString('base64url') + 'Aa1';
let cu = await call('POST', '/api/admin/users', { cookie: admin, body: { action: 'create', name: 'Pat Viewer', username: 'pat', password: vpass } });
check('Admin can add a viewer', cu.status === 200, cu.text);
check('Viewer username cannot be the admin username', (await call('POST', '/api/admin/users', { cookie: admin, body: { action: 'create', name: 'X', username: 'owner', password: vpass } })).status === 400);
check('Short viewer passwords are refused', (await call('POST', '/api/admin/users', { cookie: admin, body: { action: 'create', name: 'X', username: 'shorty', password: 'short' } })).status === 400);
const stored = await one(`SELECT pass_hash FROM viewers WHERE username = 'pat'`);
check('Viewer password is stored hashed', stored.pass_hash.startsWith('scrypt$') && !stored.pass_hash.includes(vpass));
let vl = await call('POST', '/api/auth/login', { body: { username: 'pat', password: vpass } });
const viewer = cookieFrom(vl);
check('Viewer can log in', vl.status === 200 && vl.json.role === 'viewer');
const users = await call('GET', '/api/admin/users', { cookie: admin });
check('Users panel shows last login time', users.json.users[0].last_login_at);

const ownerCalls = [
  ['GET', '/api/admin/app'], ['GET', '/api/admin/songs'], ['GET', '/api/admin/sales'], ['GET', '/api/admin/users'],
  ['POST', '/api/admin/songs', { action: 'create' }], ['POST', '/api/admin/songs', { action: 'update', id: 1, title: 'X' }],
  ['POST', '/api/admin/songs', { action: 'upload-url', id: 1, kind: 'mastered' }], ['POST', '/api/admin/songs', { action: 'file-url', id: 1, kind: 'placeholder' }],
  ['POST', '/api/admin/songs', { action: 'remove', id: 1 }], ['POST', '/api/admin/songs', { action: 'delete-file', id: 1, kind: 'mastered' }], ['POST', '/api/admin/sales', { action: 'test-purchase', cart: ['t1'], email: 'a@b.co' }],
  ['POST', '/api/admin/sales', { action: 'clear-tests' }], ['POST', '/api/admin/users', { action: 'create', name: 'a', username: 'abc', password: 'xxxxxxxxxxxx' }],
  ['POST', '/api/admin/users', { action: 'delete', id: 1 }], ['POST', '/api/admin/selfcheck', {}],
];
for (const [m, p, b] of ownerCalls) {
  const rv = await call(m, p, { cookie: viewer, body: b });
  check(`Viewer refused: ${m} ${p}${b ? ' ' + b.action : ''}`, rv.status === 403, rv.status);
  const ra = await call(m, p, { body: b });
  check(`Logged-out refused: ${m} ${p}${b ? ' ' + b.action : ''}`, ra.status === 401, ra.status);
}
const s1 = await one(`SELECT title, removed FROM songs WHERE id = 1`);
check('Refused viewer actions changed nothing', s1.title === 'Traffik N Sex' && !s1.removed);
const vc = await call('GET', '/api/viewer/sales', { cookie: viewer });
check('Viewer sales page works', vc.status === 200);
check('Viewer data is the sales summary only', Object.keys(vc.json).sort().join() === 'albums,singles,songs,split,total' && vc.json.songs.every((r) => Object.keys(r).sort().join() === 'downloads,removed,revenueCents,singles,title'), Object.keys(vc.json).join());
check('Viewer cannot post to the sales page', (await call('POST', '/api/viewer/sales', { cookie: viewer, body: {} })).status === 405);
const vapp = await call('GET', '/api/viewer/app', { cookie: viewer });
check('Viewer page has no edit controls, tabs or admin calls', vapp.status === 200 && !/\/api\/admin|<input|<textarea|<select|<form|data-tab|Security check/i.test(vapp.text) && vapp.text.includes('Revenue split') && vapp.text.includes('Single downloads'));
check('Owner Sales tab and viewer page share the same layout code', (await call('GET', '/api/admin/app', { cookie: admin })).text.includes(vapp.text.match(/function renderSalesSummary[\s\S]*?\n}\n/)[0]));

// ---------- rate limiting ----------
for (let i = 0; i < 5; i++) await call('POST', '/api/auth/login', { body: { username: 'pat', password: 'nope-nope-nope' } });
const locked = await call('POST', '/api/auth/login', { body: { username: 'pat', password: vpass } });
check('After 5 wrong passwords the account is locked for 15 minutes', locked.status === 429, locked.status);
await q(`DELETE FROM login_attempts`);

// ---------- uploads and samples ----------
let up = await upload(admin, 1, 'mastered');
check('Upload mastered song for slot 1', up.status === 200, up.text);
cat = await call('GET', '/api/catalog');
check('Mastered song alone does not make it buyable (still a placeholder clip)', cat.json.songs[0].sellable === false);
const wrong = await call('POST', '/api/admin/songs', { cookie: admin, body: { action: 'upload-done', id: 2, kind: 'mastered', key: (await one(`SELECT mastered_key k FROM songs WHERE id=1`)).k } });
check('An upload cannot be attached to a different slot', wrong.status === 400);
up = await upload(admin, 1, 'sample', { source: 'generated', start: 62, length: 45 });
check('Save a generated sample for slot 1', up.status === 200, up.text);
cat = await call('GET', '/api/catalog');
check('Song with mastered song + generated sample is buyable', cat.json.songs[0].sellable === true);
smp = await call('GET', '/api/sample?id=1');
check('Placeholder clip no longer used once a sample exists', smp.status === 302 && smp.headers.get('location').includes('/songs/1/sample-'));
check('Catalog never shows private file names', !/(mastered|interlude)-/.test(cat.text));
const keyBefore = (await one(`SELECT mastered_key k FROM songs WHERE id=1`)).k;
await upload(admin, 1, 'mastered');
const keyAfter = (await one(`SELECT mastered_key k FROM songs WHERE id=1`)).k;
check('Replacing a file swaps in the new one and removes the old', keyAfter !== keyBefore && !H.storage.store.has(keyBefore) && H.storage.store.has(keyAfter));

// ---------- test purchase, download page, email ----------
let tp = await call('POST', '/api/admin/sales', { cookie: admin, body: { action: 'test-purchase', cart: ['t2'], email: 'buyer@example.com' } });
check('Test purchase of a "Coming soon" song is refused', tp.status === 409);
tp = await call('POST', '/api/admin/sales', { cookie: admin, body: { action: 'test-purchase', cart: ['t1'], email: 'buyer@example.com' } });
check('Admin test purchase works', tp.status === 200 && tp.json.link.includes('/download#'), tp.text);
const mail = H.outbox.at(-1);
check('Download email sent with the personal link', mail && mail.to === 'buyer@example.com' && mail.text.includes(tp.json.link) && /\[TEST\]/.test(mail.subject));
const token = tp.json.link.split('#')[1];
let view = await call('POST', '/api/purchase/view', { body: { token } });
check('Download page shows the song with one button per uploaded file', view.json.status === 'paid' && view.json.items.length === 1 && view.json.items[0].files.length === 1 && view.json.items[0].files[0].name === '02 Traffik N Sex.mp3', view.text);
await upload(admin, 1, 'interlude');
view = await call('POST', '/api/purchase/view', { body: { token } });
check('After the interlude is uploaded, the page shows both files', view.json.items[0].files.map((f) => f.name).join('|') === '01 Traffik N Sex (Interlude).mp3|02 Traffik N Sex.mp3');
let lk = await call('POST', '/api/purchase/link', { body: { token, songId: 1, track: 2, visit: 'visit-aaaa-0001' } });
check('Buyer gets a signed, time-limited link with the right file name', lk.status === 200 && /exp=\d+&sig=/.test(lk.json.url) && lk.json.url.includes(encodeURIComponent('02 Traffik N Sex.mp3')));
const exp = Number(new URL(lk.json.url).searchParams.get('exp')) - Date.now() / 1000;
check('Download links expire after about 10 minutes', exp > 500 && exp <= 600, exp);
lk = await call('POST', '/api/purchase/link', { body: { token, songId: 1, track: 'zip', visit: 'visit-aaaa-0001' } });
check('"Download all as zip" gets both files', lk.status === 200 && lk.json.files.length === 2);
check('Buyer cannot download a song they did not buy', (await call('POST', '/api/purchase/link', { body: { token, songId: 2, track: 2 } })).status === 403);
check('Buyer cannot get the album zip from a single-song purchase', (await call('POST', '/api/purchase/link', { body: { token, album: true } })).status === 403);
const forged = token.split('.')[0] + '.' + 'A'.repeat(32);
check('Forged download link is refused', (await call('POST', '/api/purchase/link', { body: { token: forged, songId: 1, track: 2 } })).status === 404);
check('Download requests from other websites are refused', (await call('POST', '/api/purchase/link', { originOverride: 'https://evil.example', body: { token, songId: 1, track: 2 } })).status === 403);

// ---------- money ----------
const one99 = splitOrder(99);
check('Split for one $0.99 song: Selah 9.9¢, G3K 19.8¢, fees 18.465¢, CrownLuv the rest', Math.abs(one99.selah - 9.9) < 1e-9 && Math.abs(one99.g3k - 19.8) < 1e-9 && Math.abs(one99.fees - 18.465) < 1e-9 && Math.abs(one99.crownluv - 50.835) < 1e-9);
const three = splitOrder(297);
check('Card fee $0.15 is charged once per order, not per song', Math.abs(three.fees - (297 * 0.035 + 15)) < 1e-9);
let sales = await call('GET', '/api/admin/sales?includeTest=1', { cookie: admin });
check('Sales shows the test sale: 1 single, $0.99', sales.json.total.orders === 1 && sales.json.singles.sold === 1 && sales.json.singles.revenueCents === 99 && sales.json.songs[0].singles === 1 && sales.json.songs[0].revenueCents === 99, JSON.stringify(sales.json.songs[0]));
check('MP3 and zip in the same visit count as one single download', sales.json.songs[0].downloads === 1, sales.json.songs[0].downloads);
await call('POST', '/api/purchase/link', { body: { token, songId: 1, track: 1, visit: 'visit-bbbb-0002' } });
await call('POST', '/api/purchase/link', { body: { token, songId: 1, track: 2, visit: 'visit-bbbb-0002' } });
sales = await call('GET', '/api/admin/sales?includeTest=1', { cookie: admin });
check('Both MP3s one at a time in a new visit count once more (2 total)', sales.json.songs[0].downloads === 2 && sales.json.albums.downloads === 0, sales.json.songs[0].downloads);
check('Owner sales has no old download columns', !('perSong' in sales.json) && !/dl_|interlude_downloads|zip_downloads/.test(JSON.stringify(sales.json)));
sales = await call('GET', '/api/admin/sales', { cookie: admin });
check('Test purchases are left out of real totals by default', sales.json.total.orders === 0 && sales.json.songs[0].singles === 0);
const vs0 = (await call('GET', '/api/viewer/sales', { cookie: viewer })).json;
check('Viewer sales leave out test purchases', vs0.songs[0].singles === 0 && vs0.total.orders === 0);
const pickS = (x) => JSON.stringify({ total: x.total, albums: x.albums, singles: x.singles, split: x.split, songs: x.songs });
check('Viewer sees the same numbers as the owner', pickS(vs0) === pickS(sales.json));

// ---------- unpaid orders ----------
const ref = crypto.randomBytes(18).toString('base64url');
const pend = await one(`INSERT INTO orders (ref, email, provider, gross_cents) VALUES ($1, 'p@example.com', 'clover', 99) RETURNING id`, [ref]);
await q(`INSERT INTO order_songs (order_id, song_id, position) VALUES ($1, 1, 1)`, [pend.id]);
await q(`INSERT INTO order_items (order_id, kind, song_id, price_cents) VALUES ($1, 'song', 1, 99)`, [pend.id]);
const { tokenFor } = await import('../lib/orders.js');
const ptoken = tokenFor(ref);
check('Unpaid order: no download link', (await call('POST', '/api/purchase/link', { body: { token: ptoken, songId: 1, track: 2 } })).status === 402);
check('Unpaid order: page shows "confirming", no files', (await call('POST', '/api/purchase/view', { body: { token: ptoken } })).json.status === 'pending');

// ---------- Clover webhook (connector built, not switched on) ----------
check('Webhook is closed while no payment provider is switched on', (await call('POST', '/api/payments/webhook', { raw: '{}', headers: { 'content-type': 'application/json' } })).status === 404);
Object.assign(process.env, { PAYMENTS_PROVIDER: 'clover', CLOVER_ENV: 'sandbox', CLOVER_MERCHANT_ID: 'M1', CLOVER_PRIVATE_TOKEN: 'tok', CLOVER_WEBHOOK_SECRET: 'whsec-test' });
await q(`UPDATE orders SET provider_ref = 'CS123' WHERE id = $1`, [pend.id]);
const body = JSON.stringify({ type: 'PAYMENT', status: 'APPROVED', id: 'PAY1', data: 'CS123', merchantId: 'M1' });
const t = Math.floor(Date.now() / 1000);
const goodSig = crypto.createHmac('sha256', 'whsec-test').update(`${t}.${body}`).digest('hex');
let wh = await call('POST', '/api/payments/webhook', { raw: body, headers: { 'content-type': 'application/json', 'clover-signature': `t=${t},v1=${'0'.repeat(64)}` } });
check('Webhook with a wrong signature is refused', wh.status === 400 && (await one(`SELECT status FROM orders WHERE id=$1`, [pend.id])).status === 'pending');
let cloverAsked = false;
const saved = globalThis.fetch;
globalThis.fetch = async (url, opt) => {
  if (String(url).includes('/v3/merchants/M1/payments/PAY1')) { cloverAsked = true; return new Response(JSON.stringify({ result: 'SUCCESS', amount: 99 })); }
  return saved(url, opt);
};
wh = await call('POST', '/api/payments/webhook', { raw: body, headers: { 'content-type': 'application/json', 'clover-signature': `t=${t},v1=${goodSig}` } });
globalThis.fetch = saved;
check('Webhook with a valid signature (and confirmed with Clover) unlocks the order', wh.status === 200 && cloverAsked && (await one(`SELECT status FROM orders WHERE id=$1`, [pend.id])).status === 'paid', wh.text);
check('The buyer is emailed after the webhook', H.outbox.at(-1).to === 'p@example.com');
const vs1 = (await call('GET', '/api/viewer/sales', { cookie: viewer })).json;
check('Real sale shows on the viewer page with dollars and split', vs1.songs[0].singles === 1 && vs1.singles.revenueCents === 99 && vs1.total.grossCents === 99 && Math.abs(vs1.split.selah - 9.9) < 1e-9 && Math.abs(vs1.split.crownluv - 50.835) < 1e-9, JSON.stringify(vs1.total));
check('Viewer page still matches the owner page after a real sale', pickS(vs1) === pickS((await call('GET', '/api/admin/sales', { cookie: admin })).json));
for (const k of ['PAYMENTS_PROVIDER', 'CLOVER_ENV', 'CLOVER_MERCHANT_ID', 'CLOVER_PRIVATE_TOKEN', 'CLOVER_WEBHOOK_SECRET']) delete process.env[k];

// ---------- album ----------
for (let id = 2; id <= 12; id++) { await upload(admin, id, 'mastered'); await upload(admin, id, 'interlude'); await upload(admin, id, 'sample', { source: 'generated', start: 30, length: 50 }); }
cat = await call('GET', '/api/catalog');
check('Album becomes buyable when every song showing is ready', cat.json.album.sellable === true && cat.json.album.count === 12);
tp = await call('POST', '/api/admin/sales', { cookie: admin, body: { action: 'test-purchase', cart: ['album'], email: 'fan@example.com' } });
const atoken = tp.json.link.split('#')[1];
view = await call('POST', '/api/purchase/view', { body: { token: atoken } });
check('Album page lists all 12 songs in album order, 2 files each', view.json.kind === 'album' && view.json.items.length === 12 && view.json.items.map((i) => i.n).join() === '1,2,3,4,5,6,7,8,9,10,11,12' && view.json.items.every((i) => i.files.length === 2));
check('Album zip button waits until the zip is built', view.json.albumZip === false);
const plan = await call('POST', '/api/admin/songs', { cookie: admin, body: { action: 'album-plan' } });
check('Album zip plan lists 24 files in folders', plan.status === 200 && plan.json.files.length === 24 && plan.json.files[0].path === '01 Traffik N Sex/01 Traffik N Sex (Interlude).mp3', plan.json.files && plan.json.files[0].path);
fakeUpload(plan.json.key, 5000);
const done = await call('POST', '/api/admin/songs', { cookie: admin, body: { action: 'album-done', key: plan.json.key, sig: plan.json.sig } });
check('Album zip saved', done.status === 200, done.text);
view = await call('POST', '/api/purchase/view', { body: { token: atoken } });
lk = await call('POST', '/api/purchase/link', { body: { token: atoken, album: true, visit: 'visit-cccc-0003' } });
check('Album buyer gets the zip', view.json.albumZip === true && lk.status === 200 && lk.json.url.includes(encodeURIComponent('The Maharlika Warrior Soundtrack.zip')));
for (const sid of [1, 2, 3]) for (const track of [1, 2]) await call('POST', '/api/purchase/link', { body: { token: atoken, songId: sid, track, visit: 'visit-dddd-0004' } });
await call('POST', '/api/purchase/link', { body: { token: atoken, songId: 4, track: 'zip', visit: 'visit-dddd-0004' } });
sales = await call('GET', '/api/admin/sales?includeTest=1', { cookie: admin });
check('Album downloads: zip in one visit + file by file in another = 2', sales.json.albums.downloads === 2 && sales.json.albums.sold === 1 && sales.json.albums.revenueCents === 1199, sales.json.albums.downloads);
check('Album file-by-file downloads do not count as single downloads', sales.json.songs.find((r) => r.title === 'Picture Perfect').downloads === 0 && sales.json.songs[0].downloads === 2);
await upload(admin, 5, 'mastered');
check('Replacing a song marks the album zip out of date', (await call('POST', '/api/purchase/link', { body: { token: atoken, album: true } })).status === 409);

// ---------- slots: hidden, rename, reorder, remove, restore ----------
cat = await call('GET', '/api/catalog');
check('Empty slots 13-17 stay hidden', cat.json.songs.length === 12);
await upload(admin, 13, 'placeholder');
cat = await call('GET', '/api/catalog');
check('Slot with only a placeholder clip shows, as "Coming soon"', cat.json.songs.length === 13 && cat.json.songs[12].sellable === false && cat.json.album.count === 13 && cat.json.album.separatelyCents === 13 * 99);
check('Album goes back to "Coming soon" while a showing song is not ready', cat.json.album.sellable === false);
await call('POST', '/api/admin/songs', { cookie: admin, body: { action: 'update', id: 13, title: 'Brand New Song', credit: 'Courtney Hamilton' } });
const ids = (await q(`SELECT id FROM songs WHERE NOT removed ORDER BY position`)).map((r) => r.id);
const reordered = [13, ...ids.filter((x) => x !== 13)];
check('Reorder songs', (await call('POST', '/api/admin/songs', { cookie: admin, body: { action: 'reorder', ids: reordered } })).status === 200);
cat = await call('GET', '/api/catalog');
check('Rename and reorder show on the store', cat.json.songs[0].title === 'Brand New Song' && cat.json.songs[0].credit === 'Courtney Hamilton' && cat.json.songs[1].title === 'Traffik N Sex');
await call('POST', '/api/admin/songs', { cookie: admin, body: { action: 'remove', id: 1 } });
cat = await call('GET', '/api/catalog');
check('Removed song disappears from the store', !cat.json.songs.some((s) => s.title === 'Traffik N Sex'));
view = await call('POST', '/api/purchase/view', { body: { token } });
lk = await call('POST', '/api/purchase/link', { body: { token, songId: 1, track: 2 } });
check('Past buyer of a removed song can still download it', view.json.items[0].title === 'Traffik N Sex' && lk.status === 200);
await call('POST', '/api/admin/songs', { cookie: admin, body: { action: 'restore', id: 1 } });
check('Removed song can be added back', (await call('GET', '/api/catalog')).json.songs.some((s) => s.title === 'Traffik N Sex'));
await call('POST', '/api/admin/songs', { cookie: admin, body: { action: 'delete-placeholder', id: 13 } });
check('Deleting the only clip hides the slot again', !(await call('GET', '/api/catalog')).json.songs.some((s) => s.title === 'Brand New Song'));
const ns = await call('POST', '/api/admin/songs', { cookie: admin, body: { action: 'create' } });
check('Add a new slot (hidden until it has a clip)', ns.status === 200 && !(await call('GET', '/api/catalog')).json.songs.some((s) => s.title === 'New song'));
check('Viewer cannot delete a private file', (await call('POST', '/api/admin/songs', { cookie: viewer, body: { action: 'delete-file', id: 1, kind: 'mastered' } })).status === 403);
const df1 = await call('POST', '/api/admin/songs', { cookie: admin, body: { action: 'delete-file', id: 1, kind: 'mastered' } });
check('A file customers bought cannot be deleted (replace only)', df1.status === 409 && (await one(`SELECT mastered_key FROM songs WHERE id = 1`)).mastered_key !== null, df1.status);
await upload(admin, 14, 'mastered');
await upload(admin, 14, 'interlude');
const k14 = await one(`SELECT mastered_key, interlude_key FROM songs WHERE id = 14`);
const df2 = await call('POST', '/api/admin/songs', { cookie: admin, body: { action: 'delete-file', id: 14, kind: 'mastered' } });
const df3 = await call('POST', '/api/admin/songs', { cookie: admin, body: { action: 'delete-file', id: 14, kind: 'interlude' } });
const a14 = await one(`SELECT mastered_key, mastered_name, interlude_key FROM songs WHERE id = 14`);
check('A test upload nobody bought can be deleted', df2.status === 200 && df3.status === 200 && !a14.mastered_key && !a14.mastered_name && !a14.interlude_key && k14.mastered_key && k14.interlude_key);
check('Deleting a placeholder or sample is not allowed through delete-file', (await call('POST', '/api/admin/songs', { cookie: admin, body: { action: 'delete-file', id: 2, kind: 'placeholder' } })).status === 400);

// ---------- deactivate / delete viewer ----------
await call('POST', '/api/admin/users', { cookie: admin, body: { action: 'set-active', id: 1, active: false } });
check('Turned-off viewer is signed out immediately', (await call('GET', '/api/viewer/sales', { cookie: viewer })).status === 401);
check('Turned-off viewer cannot log in', (await call('POST', '/api/auth/login', { body: { username: 'pat', password: vpass } })).status === 401);
await call('POST', '/api/admin/users', { cookie: admin, body: { action: 'delete', id: 1 } });
check('Viewer can be deleted', (await call('GET', '/api/admin/users', { cookie: admin })).json.users.length === 0);

// ---------- built-in security self-check ----------
const selfc = await call('POST', '/api/admin/selfcheck', { cookie: admin, body: {} });
check('Built-in security self-check passes', selfc.status === 200 && selfc.json.passed, selfc.json ? selfc.json.results.filter((r) => !r.pass).map((r) => r.name + ': ' + r.detail).join('; ') : selfc.text);
check('Self-check cleaned up its temporary viewer', (await one(`SELECT count(*)::int n FROM viewers`)).n === 0);

// ---------- admin password change logs out old sessions ----------
process.env.ADMIN_PASSWORD_HASH = (await import('../lib/auth.js')).hashPassword ? await (await import('../lib/auth.js')).hashPassword('another-password-123') : '';
check('Changing the admin password in Vercel signs out old admin sessions', (await call('GET', '/api/admin/songs', { cookie: admin })).status === 401);

// ---------- clear tests ----------
const before = (await one(`SELECT count(*)::int n FROM orders WHERE is_test`)).n;
await call('POST', '/api/auth/login', { body: { username: 'owner', password: 'another-password-123' } }).then(async (r) => {
  const c = cookieFrom(r);
  const cl = await call('POST', '/api/admin/sales', { cookie: c, body: { action: 'clear-tests' } });
  check('Delete all test purchases', before > 0 && cl.json.removed === before && (await one(`SELECT count(*)::int n FROM orders WHERE is_test`)).n === 0);
  check('Real orders are kept', (await one(`SELECT count(*)::int n FROM orders WHERE NOT is_test AND status='paid'`)).n === 1);
});

// ---------- 15-minute inactivity sign-out ----------
{
  const PW = 'another-password-123';
  const ADMIN_SRC = readFileSync(new URL('../lib/ui/admin.html', import.meta.url), 'utf8');
  const VIEWER_SRC = readFileSync(new URL('../lib/ui/viewer.html', import.meta.url), 'utf8');
  const signIn = async (username = 'owner', password = PW) => cookieFrom(await call('POST', '/api/auth/login', { body: { username, password } }));
  const age = (login, minutes) => q(`UPDATE login_state SET last_active = now() - ($2 || ' minutes')::interval WHERE login = $1`, [login, String(minutes)]);
  const ok = async (cookie) => (await call('GET', '/api/admin/songs', { cookie })).status === 200;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // A browser tab running the real session-guard.js from the admin and viewer pages, with a fake clock.
  const guardSrc = readFileSync(new URL('../lib/ui/session-guard.js', import.meta.url), 'utf8');
  function openTab(cookie, isBusy = () => false) {
    const tab = { timers: [], listeners: {}, wentTo: null, inflight: 0 };
    const ctx = {
      window: { addEventListener: (type, fn) => { (tab.listeners[type] ||= []).push(fn); } },
      document: { addEventListener() {}, visibilityState: 'visible' },
      location: { replace: (u) => { tab.wentTo = u; } },
      setTimeout: (fn, ms) => { tab.timers.push({ fn, ms }); return tab.timers.length; },
      clearTimeout: () => { tab.timers = []; },
      fetch: async (path, opt) => {
        tab.inflight++;
        try {
          const r = await call(opt.method, path, { cookie, body: JSON.parse(opt.body) });
          tab.last = r.json;
          return { status: r.status, ok: r.status < 300, json: async () => r.json };
        } finally { tab.inflight--; }
      },
      isBusy, Date, Math, Number, Boolean, JSON, Promise,
    };
    vm.createContext(ctx);
    vm.runInContext(guardSrc + '\nstartSessionGuard(isBusy);', ctx);
    tab.settle = async () => { for (let i = 0; i < 200 && (tab.inflight || (!tab.timers.length && !tab.wentTo)); i++) await wait(10); await wait(5); };
    tab.click = () => (tab.listeners.pointerdown || []).forEach((f) => f());
    tab.tick = async () => { const next = tab.timers.shift(); tab.timers = []; if (next) await next.fn(); await tab.settle(); };
    return tab;
  }

  // Two devices signed in to the owner login, each with an open tab.
  const dev1 = await signIn(); const dev2 = await signIn();
  const tab1 = openTab(dev1), tab2 = openTab(dev2);
  await tab1.settle(); await tab2.settle();
  check('Both devices are signed in and their tabs keep checking', !tab1.wentTo && !tab2.wentTo && tab1.timers.length && tab2.timers.length && (await ok(dev1)) && (await ok(dev2)));
  await age('admin', 14);
  tab1.click(); await tab1.tick();
  check('A click in one tab is reported to the server and resets the 15 minutes', tab1.last && tab1.last.idleLeftSec > 880, tab1.last && tab1.last.idleLeftSec);
  await tab2.tick();
  check('Activity in one tab keeps the other device signed in', !tab2.wentTo && (await ok(dev2)) && tab2.last.idleLeftSec > 880);
  await age('admin', 14);
  const bg = await call('POST', '/api/auth/session', { cookie: dev2, body: { activity: false } });
  check('Background checks without clicks do not keep a login signed in', bg.status === 200 && bg.json.idleLeftSec <= 61, bg.json.idleLeftSec);
  const sneaky = await call('POST', '/api/auth/session', { cookie: dev2, body: { activity: true, idleSec: 99999 } });
  check('A page cannot push the clock back or claim more than a minute of past activity', sneaky.status === 200 && sneaky.json.idleLeftSec >= 840 && sneaky.json.idleLeftSec <= 841, sneaky.json.idleLeftSec);
  await age('admin', 16);
  await tab1.tick(); await tab2.tick();
  check('After 15 minutes idle, every tab on every device goes to the sign-in page by itself', tab1.wentTo === '/admin?signedout=idle' && tab2.wentTo === '/admin?signedout=idle', [tab1.wentTo, tab2.wentTo].join(' '));
  const old = await call('GET', '/api/admin/songs', { cookie: dev1 });
  check('After the limit the server refuses the old session, with the inactivity message', old.status === 401 && old.json.reason === 'idle' && old.json.error === 'You were signed out after 15 minutes of inactivity.', old.text);
  check('The other device is refused too', (await call('GET', '/api/admin/sales', { cookie: dev2 })).status === 401);
  const meIdle = await call('GET', '/api/auth/me', { cookie: dev1 });
  check('The sign-in page learns it was an inactivity sign-out', meIdle.status === 401 && meIdle.json.reason === 'idle');
  check('The sign-in page shows the inactivity message', /signedout'\) === 'idle'/.test(readFileSync(new URL('../public/admin.html', import.meta.url), 'utf8')) && readFileSync(new URL('../public/admin.html', import.meta.url), 'utf8').includes("'You were signed out after 15 minutes of inactivity.'"));
  const dev3 = await signIn();
  check('Signing in again does not bring a saved old cookie back to life', (await ok(dev3)) && !(await ok(dev1)) && !(await ok(dev2)));
  await age('admin', 16);
  check('A saved cookie is refused once the limit passes even if no page ever checked', !(await ok(dev3)));

  // A long upload: no clicks for 28 minutes, but the upload is still running.
  const up4 = await signIn();
  let uploading = true;
  const tabU = openTab(up4, () => uploading);
  await tabU.settle();
  const u = await call('POST', '/api/admin/songs', { cookie: up4, body: { action: 'upload-url', id: 14, kind: 'mastered' } });
  await age('admin', 14); await tabU.tick();
  await age('admin', 14); await tabU.tick();
  fakeUpload(u.json.key);
  const done = await call('POST', '/api/admin/songs', { cookie: up4, body: { action: 'upload-done', id: 14, kind: 'mastered', key: u.json.key, name: 'long.mp3' } });
  check('A running upload is not cut off (28 minutes without a click)', !tabU.wentTo && done.status === 200, done.status);
  uploading = false;
  check('Sample making and the album zip also count as activity on the admin page', /busy\.add\('gen' \+ s\.id\)/.test(ADMIN_SRC) && /busy\.add\('zip'\)/.test(ADMIN_SRC) && /startSessionGuard\(\(\) => busy\.size > 0\)/.test(ADMIN_SRC));
  await call('POST', '/api/admin/songs', { cookie: up4, body: { action: 'delete-file', id: 14, kind: 'mastered' } });

  // Log out ends every session of that login.
  const l1 = await signIn(); const l2 = await signIn();
  const vpw = crypto.randomBytes(9).toString('base64url') + 'Aa1';
  await call('POST', '/api/admin/users', { cookie: l1, body: { action: 'create', name: 'Sam Viewer', username: 'sam', password: vpw } });
  const v1 = await signIn('sam', vpw); const v2 = await signIn('sam', vpw);
  const tabL2 = openTab(l2); await tabL2.settle();
  const lo = await call('POST', '/api/auth/logout', { cookie: l1, body: {} });
  await tabL2.tick();
  check('Log out signs the owner out on every device and tab', lo.status === 200 && !(await ok(l1)) && !(await ok(l2)) && tabL2.wentTo === '/admin', tabL2.wentTo);
  check('After Log out the sign-in page does not show the inactivity message', tabL2.wentTo === '/admin');
  check('Owner Log out does not sign out viewers', (await call('GET', '/api/viewer/sales', { cookie: v1 })).status === 200);
  check('Admin and viewer pages run the session guard and Log out uses it', ADMIN_SRC.includes("guard.leave('logout')") && VIEWER_SRC.includes("guard.leave('logout')") && VIEWER_SRC.includes('startSessionGuard('));
  await call('POST', '/api/auth/logout', { cookie: v1, body: {} });
  check('Viewer Log out ends that viewer on every device', (await call('GET', '/api/viewer/sales', { cookie: v2 })).status === 401);
  await age('viewer:' + (await one(`SELECT id FROM viewers WHERE username = 'sam'`)).id, 0);
  const v3 = await signIn('sam', vpw); const v4 = await signIn('sam', vpw);
  const l3 = await signIn();
  const vid = (await one(`SELECT id FROM viewers WHERE username = 'sam'`)).id;
  await call('POST', '/api/admin/users', { cookie: l3, body: { action: 'set-active', id: vid, active: false } });
  check('Turning a viewer off signs them out everywhere at once', (await call('GET', '/api/viewer/sales', { cookie: v3 })).status === 401 && (await call('GET', '/api/viewer/sales', { cookie: v4 })).status === 401);
  await call('POST', '/api/admin/users', { cookie: l3, body: { action: 'set-active', id: vid, active: true } });
  const v5 = await signIn('sam', vpw);
  await age('viewer:' + vid, 16);
  const vi = await call('GET', '/api/viewer/sales', { cookie: v5 });
  check('Viewer logins are signed out after 15 minutes idle too', vi.status === 401 && vi.json.reason === 'idle');
  const v7 = await signIn('sam', vpw);
  await call('POST', '/api/admin/users', { cookie: l3, body: { action: 'delete', id: vid } });
  check('Deleting a viewer signs them out everywhere at once', (await call('GET', '/api/viewer/sales', { cookie: v7 })).status === 401);
  const v6login = await call('POST', '/api/auth/login', { body: { username: 'owner', password: PW } });
  check('Owner can sign in again after everything', v6login.status === 200);
}

console.log(results.join('\n'));
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
