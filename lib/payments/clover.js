// Clover Hosted Checkout connector. NOT ACTIVE until PAYMENTS_PROVIDER=clover and the
// variables below are set in Vercel.
//
// Before switching it on, check these details against Clover's current Hosted Checkout
// documentation for the account TD Bank gives you (endpoints, webhook header format,
// payment lookup), and run a sandbox payment end to end.
//
// Environment variables:
//   CLOVER_ENV             "sandbox" or "production"
//   CLOVER_MERCHANT_ID     your Clover merchant ID
//   CLOVER_PRIVATE_TOKEN   Ecommerce API private token (Clover dashboard > Ecommerce API tokens)
//   CLOVER_WEBHOOK_SECRET  Hosted Checkout webhook signing secret
//
// Flow: the server creates a checkout session, the buyer pays on Clover's page (card
// details never touch this site), Clover redirects them back to their download page, and
// Clover's signed webhook is what unlocks the downloads.
import crypto from 'node:crypto';
import { HttpError } from '../http.js';

export const name = 'clover';

const BASES = {
  sandbox: 'https://apisandbox.dev.clover.com',
  production: 'https://api.clover.com',
};

export function isConfigured() {
  return Boolean(
    process.env.CLOVER_MERCHANT_ID && process.env.CLOVER_PRIVATE_TOKEN && process.env.CLOVER_WEBHOOK_SECRET &&
      BASES[process.env.CLOVER_ENV || ''],
  );
}

function base() {
  return BASES[process.env.CLOVER_ENV];
}

export async function createCheckout({ order, lineItems, email, successUrl, cancelUrl }) {
  const res = await fetch(`${base()}/invoicingcheckoutservice/v1/checkouts`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.CLOVER_PRIVATE_TOKEN}`,
      'X-Clover-Merchant-Id': process.env.CLOVER_MERCHANT_ID,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      customer: { email },
      shoppingCart: {
        lineItems: lineItems.map((li) => ({ name: li.name.slice(0, 127), price: li.priceCents, unitQty: 1 })),
      },
      redirectUrls: { success: successUrl, failure: cancelUrl, cancel: cancelUrl },
    }),
  });
  if (!res.ok) {
    console.error('Clover checkout failed', res.status, await res.text().catch(() => ''));
    throw new HttpError(502, 'The payment page could not be opened. Please try again.');
  }
  const data = await res.json();
  if (!data.href || !data.checkoutSessionId) throw new HttpError(502, 'Unexpected reply from the payment provider.');
  return { redirectUrl: data.href, providerRef: data.checkoutSessionId, orderId: order.id };
}

// Clover signs Hosted Checkout webhooks with a header like:  Clover-Signature: t=<unix>,v1=<hex HMAC-SHA256>
// computed over "<t>.<raw body>" with the webhook signing secret.
export async function verifyWebhook(request, rawBody) {
  const header = request.headers.get('clover-signature') || '';
  const parts = Object.fromEntries(
    header.split(',').map((kv) => {
      const i = kv.indexOf('=');
      return [kv.slice(0, i).trim(), kv.slice(i + 1).trim()];
    }),
  );
  const t = Number(parts.t);
  if (!t || !parts.v1) throw new HttpError(400, 'Missing signature');
  if (Math.abs(Date.now() / 1000 - t) > 300) throw new HttpError(400, 'Stale signature');
  const expected = crypto.createHmac('sha256', process.env.CLOVER_WEBHOOK_SECRET).update(`${parts.t}.${rawBody}`).digest('hex');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(parts.v1, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new HttpError(400, 'Bad signature');

  let evt;
  try {
    evt = JSON.parse(rawBody);
  } catch {
    throw new HttpError(400, 'Bad payload');
  }
  const approved = evt.type === 'PAYMENT' && String(evt.status).toUpperCase() === 'APPROVED';
  return { providerRef: evt.data, paymentRef: evt.id, paid: approved };
}

// Second check after a valid signature: ask Clover directly that the payment succeeded
// for the expected amount.
export async function confirmPayment(paymentRef, expectedCents) {
  if (!paymentRef) return false;
  const res = await fetch(
    `${base()}/v3/merchants/${encodeURIComponent(process.env.CLOVER_MERCHANT_ID)}/payments/${encodeURIComponent(paymentRef)}`,
    { headers: { Authorization: `Bearer ${process.env.CLOVER_PRIVATE_TOKEN}` } },
  );
  if (!res.ok) return false;
  const p = await res.json();
  return p.result === 'SUCCESS' && Number(p.amount) === Number(expectedCents);
}
