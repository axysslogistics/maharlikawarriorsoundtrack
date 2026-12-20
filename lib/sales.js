// The sales summary shown on the owner's Sales tab and, read-only, on the viewer page.
// Both pages use this one function so their numbers always match.
// Contains only totals: no buyer names or emails, no order details, no files, no settings.
import { q, one } from './db.js';
import { sumSplits } from './money.js';

// One "download" = one visit to the buyer's download page in which they downloaded that purchase,
// whether they took the zip or the MP3s one at a time. Rows logged before visits were recorded
// count one each.
const VISIT = `d.order_id::text || ':' || COALESCE(d.visit, 'row' || d.id::text)`;
const SONG_ITEM = `EXISTS (SELECT 1 FROM order_items si WHERE si.order_id = d.order_id AND si.kind = 'song' AND si.song_id = d.song_id)`;
const ALBUM_ITEM = `EXISTS (SELECT 1 FROM order_items ai WHERE ai.order_id = d.order_id AND ai.kind = 'album')`;

export async function salesSummary({ includeTest = false } = {}) {
  const tf = includeTest ? '' : 'AND NOT o.is_test';
  const paid = await q(`SELECT o.id, o.gross_cents FROM orders o WHERE o.status = 'paid' ${tf}`);
  const split = sumSplits(paid);

  const rows = await q(
    `SELECT s.id, s.title, s.position, s.removed,
            (s.sample_key IS NOT NULL OR s.placeholder_key IS NOT NULL) AS has_clip,
            COALESCE(x.sold, 0)::int AS singles, COALESCE(x.cents, 0)::int AS revenue_cents,
            COALESCE(y.n, 0)::int AS downloads
       FROM songs s
       LEFT JOIN (SELECT oi.song_id, count(*) AS sold, sum(oi.price_cents) AS cents
                    FROM order_items oi JOIN orders o ON o.id = oi.order_id
                   WHERE oi.kind = 'song' AND o.status = 'paid' ${tf} GROUP BY oi.song_id) x ON x.song_id = s.id
       LEFT JOIN (SELECT d.song_id, count(DISTINCT ${VISIT}) AS n
                    FROM downloads d JOIN orders o ON o.id = d.order_id
                   WHERE d.song_id IS NOT NULL AND o.status = 'paid' ${tf} AND ${SONG_ITEM}
                   GROUP BY d.song_id) y ON y.song_id = s.id
      ORDER BY s.removed, s.position, s.id`,
  );
  const album = await one(
    `SELECT
       (SELECT count(*)::int FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE oi.kind = 'album' AND o.status = 'paid' ${tf}) AS sold,
       (SELECT COALESCE(sum(oi.price_cents), 0)::int FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE oi.kind = 'album' AND o.status = 'paid' ${tf}) AS revenue_cents,
       (SELECT count(DISTINCT ${VISIT})::int FROM downloads d JOIN orders o ON o.id = d.order_id
         WHERE o.status = 'paid' ${tf} AND ${ALBUM_ITEM}
           AND (d.file = 'album_zip' OR (d.song_id IS NOT NULL AND NOT ${SONG_ITEM}))) AS downloads`,
  );

  const songs = rows
    .filter((r) => (!r.removed && r.has_clip) || r.singles > 0 || r.downloads > 0)
    .map((r) => ({ title: r.title, removed: Boolean(r.removed), singles: r.singles, revenueCents: r.revenue_cents, downloads: r.downloads }));

  return {
    total: { grossCents: split.gross, orders: split.orders },
    albums: { sold: album.sold, revenueCents: album.revenue_cents, downloads: album.downloads },
    singles: { sold: songs.reduce((a, r) => a + r.singles, 0), revenueCents: songs.reduce((a, r) => a + r.revenueCents, 0) },
    split: { selah: split.selah, g3k: split.g3k, fees: split.fees, crownluv: split.crownluv, gross: split.gross },
    songs,
  };
}
