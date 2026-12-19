// Public: the songs that show on the store, with sample addresses and "can be bought" flags.
// Never includes private file locations.
import crypto from 'node:crypto';
import { handle, json } from '../lib/http.js';
import { storeSongs, albumInfo, isSellable, publicSampleKey } from '../lib/catalog.js';
import { activeProvider } from '../lib/payments/index.js';

const ver = (k) => crypto.createHash('sha256').update(String(k)).digest('hex').slice(0, 10);

export const GET = handle(async () => {
  const visible = await storeSongs();
  const album = albumInfo(visible);
  return json(
    {
      songs: visible.map((s, i) => ({
        id: `t${s.id}`,
        n: i + 1,
        title: s.title,
        credit: s.credit,
        sample: `/api/sample?id=${s.id}&v=${ver(publicSampleKey(s))}`,
        sellable: isSellable(s),
      })),
      album,
      checkoutActive: Boolean(activeProvider()),
    },
    200,
    { 'Cache-Control': 'public, max-age=0, s-maxage=20, stale-while-revalidate=120' },
  );
});
