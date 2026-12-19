// Read-only sales counts for viewer accounts: singles sold per song and album bundles sold.
// Counts only: no money, prices, buyers, files or settings. Test purchases are excluded.
import { viewerGet } from '../../lib/route.js';
import { json } from '../../lib/http.js';
import { q, one } from '../../lib/db.js';

export const GET = viewerGet(async () => {
  const rows = await q(
    `SELECT s.id, s.title, s.position, s.removed, (s.sample_key IS NOT NULL OR s.placeholder_key IS NOT NULL) AS has_clip,
            count(oi.id) FILTER (WHERE o.id IS NOT NULL)::int AS singles
       FROM songs s
       LEFT JOIN order_items oi ON oi.song_id = s.id AND oi.kind = 'song'
       LEFT JOIN orders o ON o.id = oi.order_id AND o.status = 'paid' AND NOT o.is_test
      GROUP BY s.id ORDER BY s.removed, s.position, s.id`,
  );
  const visibleRows = rows.filter((r) => (!r.removed && r.has_clip) || r.singles > 0);
  const albums = await one(
    `SELECT count(*)::int AS n FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE oi.kind = 'album' AND o.status = 'paid' AND NOT o.is_test`,
  );
  return json({
    songs: visibleRows.map((r) => ({ title: r.title, singles: r.singles })),
    albums: albums.n,
  });
});
