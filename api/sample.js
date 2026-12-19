// Public: plays a song's public sample. Redirects to the generated/manual sample (a short-lived
// signed address for the low-bitrate sample only) or, until one exists, the placeholder clip.
import { handle, redirect, HttpError } from '../lib/http.js';
import { one } from '../lib/db.js';
import { isVisible, publicSampleKey } from '../lib/catalog.js';
import { signedGet } from '../lib/storage.js';

export const GET = handle(async (request) => {
  const id = Number(new URL(request.url).searchParams.get('id'));
  if (!Number.isInteger(id) || id < 1) throw new HttpError(404, 'Not found');
  const s = await one(`SELECT * FROM songs WHERE id = $1`, [id]);
  if (!s || !isVisible(s)) throw new HttpError(404, 'Not found');
  const key = publicSampleKey(s);
  const cache = { 'Cache-Control': 'public, max-age=300, s-maxage=600' };
  if (key.startsWith('static:')) return redirect(`/${key.slice(7)}`, 302, cache);
  if (!key.startsWith('songs/') || !/\/(sample|placeholder)-/.test(key)) throw new HttpError(404, 'Not found');
  return redirect(await signedGet(key, { expires: 3600, contentType: 'audio/mpeg' }), 302, cache);
});
