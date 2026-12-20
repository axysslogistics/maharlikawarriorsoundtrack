// Master admin only: sales summary (same numbers viewers see), recent orders, and test purchases.
import { adminGet, adminPost } from '../../lib/route.js';
import { json, readJson, HttpError, int } from '../../lib/http.js';
import { q, one } from '../../lib/db.js';
import { salesSummary } from '../../lib/sales.js';
import { priceCart, createOrder, markPaid, cleanEmail, siteUrl, downloadLink, sendOrderEmail, orderLabel } from '../../lib/orders.js';

export const GET = adminGet(async (request) => {
  const includeTest = new URL(request.url).searchParams.get('includeTest') === '1';
  const testFilter = includeTest ? '' : 'AND NOT o.is_test';
  const summary = await salesSummary({ includeTest });
  // Owner only: recent orders (with buyer email) for resending links and checking delivery.
  const recent = await q(
    `SELECT o.id, o.ref, o.email, o.status, o.is_test, o.gross_cents, o.created_at, o.paid_at, o.emailed_at, o.email_error,
            (SELECT count(DISTINCT COALESCE(d.visit, 'row' || d.id::text))::int FROM downloads d WHERE d.order_id = o.id) AS downloads
       FROM orders o WHERE o.status = 'paid' ${testFilter} ORDER BY o.paid_at DESC NULLS LAST LIMIT 50`,
  );
  const recentWithLabels = [];
  for (const o of recent) recentWithLabels.push({ ...o, ref: o.ref.slice(0, 8), label: await orderLabel(o.id) });
  const tests = await one(`SELECT count(*)::int AS n FROM orders WHERE is_test`);
  return json({ includeTest, testOrders: tests.n, ...summary, recent: recentWithLabels });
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
