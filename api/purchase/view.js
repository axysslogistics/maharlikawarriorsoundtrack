// Public (with a personal download token): what this purchase includes.
import { publicPost } from '../../lib/route.js';
import { json, readJson, HttpError } from '../../lib/http.js';
import { q } from '../../lib/db.js';
import { orderFromToken } from '../../lib/orders.js';
import { fileNameFor, storeSongs, albumZipState, ALBUM_ZIP_NAME } from '../../lib/catalog.js';

export const POST = publicPost(async (request) => {
  const { token } = await readJson(request);
  const order = await orderFromToken(token);
  if (!order) throw new HttpError(404, 'This download link is not valid.');
  if (order.status !== 'paid') return json({ status: order.status });
  const kinds = await q(`SELECT kind FROM order_items WHERE order_id = $1`, [order.id]);
  const isAlbum = kinds.some((k) => k.kind === 'album');
  const rows = await q(
    `SELECT s.*, os.position AS bought_position FROM order_songs os JOIN songs s ON s.id = os.song_id
      WHERE os.order_id = $1 ORDER BY os.position`,
    [order.id],
  );
  let albumZip = false;
  if (isAlbum) {
    const state = await albumZipState(await storeSongs());
    albumZip = state.current;
  }
  return json({
    status: 'paid',
    isTest: order.is_test,
    kind: isAlbum ? 'album' : 'songs',
    albumZip,
    albumZipName: ALBUM_ZIP_NAME,
    items: rows.map((s) => ({
      songId: s.id,
      n: s.bought_position,
      title: s.title,
      credit: s.credit,
      files: [
        ...(s.interlude_key ? [{ track: 1, name: fileNameFor(s, 1) }] : []),
        ...(s.mastered_key ? [{ track: 2, name: fileNameFor(s, 2) }] : []),
      ],
    })),
  });
});
