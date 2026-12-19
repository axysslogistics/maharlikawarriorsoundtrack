// Master admin only: sales counts, downloads, revenue split, and test purchases.
import { adminGet, adminPost } from '../../lib/route.js';
import { json, readJson, HttpError, int } from '../../lib/http.js';
import { q, one } from '../../lib/db.js';
import { sumSplits, SPLIT } from '../../lib/money.js';
import { priceCart, createOrder, markPaid, cleanEmail, siteUrl, downloadLink, sendOrderEmail, orderLabel } from '../../lib/orders.js';

export const GET = adminGet(async (request) => {
  const includeTest = new URL(request.url).searchParams.get('includeTest') === '1';
  const testFilter = includeTest ? '' : 'AND NOT o.is_test';
  const paid = await q(`SELECT o.id, o.gross_cents FROM orders o WHERE o.status = 'paid' ${testFilter}`);
  const split = sumSplits(paid);

  const perSong = await q(
    `SELECT s.id, s.title, s.position, s.removed,
       (SELECT count(*)::int FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE oi.song_id = s.id AND oi.kind = 'song' AND o.status = 'paid' ${testFilter}) AS singles,
       (SELECT count(*)::int FROM downloads d JOIN orders o ON o.id = d.order_id
         WHERE d.song_id = s.id AND d.file = 'interlude' ${testFilter}) AS dl_interlude,
       (SELECT count(*)::int FROM downloads d JOIN orders o ON o.id = d.order_id
         WHERE d.song_id = s.id AND d.file = 'mastered' ${testFilter}) AS dl_mastered,
       (SELECT count(*)::int FROM downloads d JOIN orders o ON o.id = d.order_id
         WHERE d.song_id = s.id AND d.file = 'song_zip' ${testFilter}) AS dl_zip
     FROM songs s ORDER BY s.removed, s.position, s.id`,
  );
  const album = await one(
    `SELECT
       (SELECT count(*)::int FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE oi.kind = 'album' AND o.status = 'paid' ${testFilter}) AS sold,
       (SELECT COALESCE(sum(oi.price_cents), 0)::int FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE oi.kind = 'album' AND o.status = 'paid' ${testFilter}) AS revenue_cents,
       (SELECT count(*)::int FROM downloads d JOIN orders o ON o.id = d.order_id
         WHERE d.file = 'album_zip' ${testFilter}) AS zip_downloads`,
  );
  const recent = await q(
    `SELECT o.id, o.ref, o.email, o.status, o.is_test, o.gross_cents, o.created_at, o.paid_at, o.emailed_at, o.email_error,
            (SELECT count(*)::int FROM downloads d WHERE d.order_id = o.id) AS downloads
       FROM orders o WHERE o.status = 'paid' ${testFilter} ORDER BY o.paid_at DESC NULLS LAST LIMIT 50`,
  );
  const recentWithLabels = [];
  for (const o of recent) recentWithLabels.push({ ...o, ref: o.ref.slice(0, 8), label: await orderLabel(o.id) });
  const tests = await one(`SELECT count(*)::int AS n FROM orders WHERE is_test`);

  return json({
    includeTest,
    testOrders: tests.n,
    split,
    rules: SPLIT,
    perSong: perSong
      .filter((r) => !r.removed || r.singles > 0 || r.dl_mastered > 0)
      .map((r) => ({ ...r, revenue_cents: r.singles * 99 })),
    album,
    recent: recentWithLabels,
  });
});

export const POST = adminPost(async (request) => {
  const b = await readJson(request);
  switch (b.action) {
    case 'test-purchase': {
      const email = cleanEmail(b.email);
      const priced = await priceCart(b.cart);
      const order = await createOrder({ priced, email, provider: 'test', isTest: true });
      const base = siteUrl(request);
      const r = await markPaid(order.id, 'test', base);
      return json({ ok: true, link: downloadLink(base, order.ref), email: r.email || null });
    }
    case 'resend-email': {
      const o = await one(`SELECT * FROM orders WHERE id = $1 AND status = 'paid'`, [int(b.orderId)]);
      if (!o) throw new HttpError(404, 'Order not found.');
      return json({ ok: true, email: await sendOrderEmail(o, siteUrl(request)) });
    }
    case 'open-link': {
      const o = await one(`SELECT * FROM orders WHERE id = $1 AND status = 'paid'`, [int(b.orderId)]);
      if (!o) throw new HttpError(404, 'Order not found.');
      return json({ link: downloadLink(siteUrl(request), o.ref) });
    }
    case 'clear-tests': {
      const r = await q(`DELETE FROM orders WHERE is_test RETURNING id`);
      return json({ ok: true, removed: r.length });
    }
    default:
      throw new HttpError(400, 'Unknown action.');
  }
});
