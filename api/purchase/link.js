// Public (with a personal download token): a download address for one file that stops
// working after 10 minutes. Each request is logged with the page visit it came from, so the sales
// page can count one download per visit whether the buyer takes the zip or the MP3s one by one.
import { publicPost } from '../../lib/route.js';
import { json, readJson, HttpError } from '../../lib/http.js';
import { q, one } from '../../lib/db.js';
import { orderFromToken } from '../../lib/orders.js';
import { fileNameFor, storeSongs, albumZipState, ALBUM_ZIP_NAME } from '../../lib/catalog.js';
import { signedGet } from '../../lib/storage.js';

const TTL = 600;

export const POST = publicPost(async (request) => {
  const body = await readJson(request);
  const order = await orderFromToken(body.token);
  if (!order) throw new HttpError(404, 'This download link is not valid.');
  if (order.status !== 'paid') throw new HttpError(402, 'This purchase has not been confirmed yet.');
  const visit = typeof body.visit === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(body.visit) ? body.visit : null;

  if (body.album === true) {
    const kinds = await q(`SELECT kind FROM order_items WHERE order_id = $1`, [order.id]);
    if (!kinds.some((k) => k.kind === 'album')) throw new HttpError(403, 'Not part of this purchase.');
    const state = await albumZipState(await storeSongs());
    if (!state.current) throw new HttpError(409, 'The album zip is being updated. Please use the individual buttons for now.');
    await q(`INSERT INTO downloads (order_id, song_id, file, visit) VALUES ($1, NULL, 'album_zip', $2)`, [order.id, visit]);
    return json({ url: await signedGet(state.zip.key, { expires: TTL, filename: ALBUM_ZIP_NAME, contentType: 'application/zip' }) });
  }

  const songId = Number(body.songId);
  const s = await one(
    `SELECT s.* FROM order_songs os JOIN songs s ON s.id = os.song_id WHERE os.order_id = $1 AND os.song_id = $2`,
    [order.id, Number.isInteger(songId) ? songId : -1],
  );
  if (!s) throw new HttpError(403, 'Not part of this purchase.');

  const fileFor = async (track) => {
    const key = track === 1 ? s.interlude_key : s.mastered_key;
    if (!key) return null;
    const name = fileNameFor(s, track);
    return { name, url: await signedGet(key, { expires: TTL, filename: name, contentType: 'audio/mpeg' }) };
  };

  if (body.track === 'zip') {
    const files = (await Promise.all([fileFor(1), fileFor(2)])).filter(Boolean);
    if (!files.length) throw new HttpError(404, 'File not available yet.');
    await q(`INSERT INTO downloads (order_id, song_id, file, visit) VALUES ($1, $2, 'song_zip', $3)`, [order.id, s.id, visit]);
    return json({ files });
  }
  const track = Number(body.track);
  if (track !== 1 && track !== 2) throw new HttpError(400, 'Unknown file.');
  const f = await fileFor(track);
  if (!f) throw new HttpError(404, 'File not available yet.');
  await q(`INSERT INTO downloads (order_id, song_id, file, visit) VALUES ($1, $2, $3, $4)`, [order.id, s.id, track === 1 ? 'interlude' : 'mastered', visit]);
  return json({ url: f.url, name: f.name });
});
