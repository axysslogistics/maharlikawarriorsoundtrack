// Public: payment provider webhook. The ONLY way a real order becomes paid.
// The signature is verified with the provider's secret before anything happens.
import { handle, json, HttpError } from '../../lib/http.js';
import { activeProvider } from '../../lib/payments/index.js';
import { one } from '../../lib/db.js';
import { markPaid } from '../../lib/orders.js';

export const POST = handle(async (request) => {
  const provider = activeProvider();
  if (!provider) throw new HttpError(404, 'Not found');
  const raw = await request.text();
  if (raw.length > 256 * 1024) throw new HttpError(413, 'Too large');
  const evt = await provider.verifyWebhook(request, raw); // throws if the signature is wrong
  if (!evt.paid || !evt.providerRef) return json({ ok: true, ignored: true });
  const order = await one(`SELECT * FROM orders WHERE provider = $1 AND provider_ref = $2`, [provider.name, String(evt.providerRef)]);
  if (!order) return json({ ok: true, ignored: 'unknown order' });
  if (order.status === 'paid') return json({ ok: true, already: true });
  if (provider.confirmPayment && !(await provider.confirmPayment(evt.paymentRef, order.gross_cents))) {
    console.error('Payment could not be confirmed with provider', order.id);
    return json({ ok: true, ignored: 'not confirmed' });
  }
  await markPaid(order.id, null); // keep the checkout session id as the reference
  return json({ ok: true });
});
