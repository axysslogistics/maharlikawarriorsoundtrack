// Revenue split rules:
//   Selah Freedom  10% of the order total
//   Graphics 3K    20% of the order total
//   TD Bank fees   3.5% of the order total + $0.15, once per order (per checkout)
//   CrownLuv       everything left
// Amounts are kept in fractional cents and only rounded for display, so totals do not drift.
export const SPLIT = { selah: 0.10, g3k: 0.20, feePct: 0.035, feeFixedCents: 15 };

export function splitOrder(grossCents) {
  const selah = grossCents * SPLIT.selah;
  const g3k = grossCents * SPLIT.g3k;
  const fees = grossCents * SPLIT.feePct + SPLIT.feeFixedCents;
  return { gross: grossCents, selah, g3k, fees, crownluv: grossCents - selah - g3k - fees };
}

export function sumSplits(orders) {
  const t = { gross: 0, selah: 0, g3k: 0, fees: 0, crownluv: 0, orders: 0 };
  for (const o of orders) {
    const s = splitOrder(o.gross_cents);
    for (const k of ['gross', 'selah', 'g3k', 'fees', 'crownluv']) t[k] += s[k];
    t.orders += 1;
  }
  return t;
}

export const dollars = (cents) => (Math.round(cents) / 100).toFixed(2);
