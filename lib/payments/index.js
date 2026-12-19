// The one place the site talks to a payment provider.
//
// A provider module exports:
//   name
//   isConfigured()                             -> true when all its env vars are present
//   createCheckout({ order, lineItems, email, successUrl, cancelUrl })
//                                              -> { redirectUrl, providerRef }
//   verifyWebhook(request, rawBody)            -> { providerRef, paid, paymentRef } or throws
//
// Real checkout stays OFF until PAYMENTS_PROVIDER is set in Vercel (for example "clover")
// AND that provider's credentials are present. Until then the public Checkout button keeps
// its "not active yet" message.
import * as clover from './clover.js';

const PROVIDERS = { clover };

export function activeProvider() {
  const name = (process.env.PAYMENTS_PROVIDER || '').trim().toLowerCase();
  const p = PROVIDERS[name];
  if (!p || !p.isConfigured()) return null;
  return p;
}

export function providerByName(name) {
  return PROVIDERS[String(name || '').toLowerCase()] || null;
}
