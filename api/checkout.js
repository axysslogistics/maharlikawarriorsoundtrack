// Public: start a checkout. Stays switched off until a payment provider is connected.
import { publicPost, } from '../lib/route.js';
import { json, readJson, HttpError } from '../lib/http.js';
import { activeProvider } from '../lib/payments/index.js';
import { priceCart, createOrder, cleanEmail, siteUrl, tokenFor } from '../lib/orders.js';
import { q } from '../lib/db.js';

export const POST = publicPost(async (request) => {
  const provider = activeProvider();
  if (!provider) {
    throw new HttpError(503, 'Checkout opens once the bank payment setup is connected. Nothing has been charged.', { inactive: true });
  }
  const body = await readJson(request);
  const email = cleanEmail(body.email);
  const priced = await priceCart(body.cart);
  const order = await createOrder({ priced, email, provider: provider.name, isTest: false });
  const base = siteUrl(request);
  const r = await provider.createCheckout({
    order,
    lineItems: priced.lineItems,
    email,
    successUrl: `${base}/download?t=${encodeURIComponent(tokenFor(order.ref))}`,
    cancelUrl: `${base}/#album`,
  });
  await q(`UPDATE orders SET provider_ref = $2 WHERE id = $1`, [order.id, r.providerRef]);
  return json({ redirectUrl: r.redirectUrl });
});
