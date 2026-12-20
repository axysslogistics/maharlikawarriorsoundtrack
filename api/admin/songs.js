// Master admin only: manage song slots, uploads, samples and the album zip.
import { adminGet, adminPost } from '../../lib/route.js';
import { json, readJson, HttpError, str, int } from '../../lib/http.js';
import { q, one, tx, setMeta, getMeta } from '../../lib/db.js';
import {
  allSongs, storeSongs, isVisible, isSellable, albumInfo, albumZipState, albumSignature,
  fileNameFor, folderNameFor,
} from '../../lib/catalog.js';
import { signedGet, signedPut, headObject, deleteObject, newKey, storageConfigured } from '../../lib/storage.js';
import { emailConfigured } from '../../lib/email.js';
import { activeProvider } from '../../lib/payments/index.js';

const KINDS = ['interlude', 'mastered', 'sample', 'placeholder'];
const MAX_BYTES = { interlude: 300e6, mastered: 300e6, sample: 8e6, placeholder: 8e6 };
const COL = { interlude: 'interlude_key', mastered: 'mastered_key', sample: 'sample_key', placeholder: 'placeholder_key' };

function describe(s, soldCount) {
  return {
    id: s.id,
    position: s.position,
    title: s.title,
    credit: s.credit,
    removed: s.removed,
    visible: isVisible(s),
    sellable: isSellable(s),
    sold: soldCount || 0,
    placeholder: s.placeholder_key ? { static: s.placeholder_key.startsWith('static:'), unmastered: s.placeholder_unmastered } : null,
    sample: s.sample_key ? { source: s.sample_source, start: s.sample_start, length: s.sample_length } : null,
    sampleLength: s.sample_length,
    sampleStart: s.sample_start,
    interlude: s.interlude_key ? { name: s.interlude_name, size: Number(s.interlude_size), at: s.interlude_at } : null,
    mastered: s.mastered_key ? { name: s.mastered_name, size: Number(s.mastered_size), at: s.mastered_at } : null,
    publicHears: s.sample_key ? (s.sample_source === 'manual' ? 'manual sample' : 'generated sample') : s.placeholder_key ? 'unmastered placeholder' : 'nothing',
  };
}

export const GET = adminGet(async () => {
  const songs = await allSongs();
  const sold = await q(
    `SELECT os.song_id, count(*)::int AS n FROM order_songs os JOIN orders o ON o.id = os.order_id
      WHERE o.status = 'paid' GROUP BY os.song_id`,
  );
  const soldMap = Object.fromEntries(sold.map((r) => [r.song_id, r.n]));
  const visible = await storeSongs();
  const zip = await albumZipState(visible);
  return json({
    songs: songs.map((s) => describe(s, soldMap[s.id])),
    album: { ...albumInfo(visible), zipCurrent: zip.current, zipBuiltAt: zip.zip ? zip.zip.built_at : null, zipSize: zip.zip ? zip.zip.size : null },
    services: { storage: storageConfigured(), email: emailConfigured(), checkout: Boolean(activeProvider()) },
  });
});

async function getSong(id) {
  const s = await one(`SELECT * FROM songs WHERE id = $1`, [int(id)]);
  if (!s) throw new HttpError(404, 'Song slot not found.');
  return s;
}


export const POST = adminPost(async (request) => {
  const b = await readJson(request);
  switch (b.action) {
    case 'create': {
      const m = await one(`SELECT COALESCE(max(position), 0) + 1 AS p FROM songs`);
      const s = await one(`INSERT INTO songs (position, title, placeholder_unmastered) VALUES ($1, 'New song', false) RETURNING *`, [m.p]);
      return json({ ok: true, id: s.id });
    }
    case 'update': {
      const s = await getSong(b.id);
      const title = b.title !== undefined ? str(b.title, 120) : s.title;
      if (!title) throw new HttpError(400, 'The song title cannot be empty.');
      const credit = b.credit !== undefined ? str(b.credit, 200) : s.credit;
      let len = s.sample_length;
      if (b.sampleLength !== undefined) {
        len = Number(b.sampleLength);
        if (!(len >= 5 && len <= 180)) throw new HttpError(400, 'Sample length must be between 5 and 180 seconds.');
      }
      await q(`UPDATE songs SET title = $2, credit = $3, sample_length = $4, updated_at = now() WHERE id = $1`, [s.id, title, credit, len]);
      return json({ ok: true });
    }
    case 'reorder': {
      if (!Array.isArray(b.ids)) throw new HttpError(400, 'Missing order.');
      const ids = b.ids.map(int);
      const active = (await q(`SELECT id FROM songs WHERE NOT removed`)).map((r) => r.id).sort((x, y) => x - y);
      if (ids.length !== active.length || [...ids].sort((x, y) => x - y).some((v, i) => v !== active[i])) {
        throw new HttpError(409, 'The song list changed. Reload the page and try again.');
      }
      await tx(ids.map((id, i) => [`UPDATE songs SET position = $2 WHERE id = $1`, [id, i + 1]]));
      return json({ ok: true });
    }
    case 'remove': {
      // Hides the slot from the store. Files are kept so past buyers' downloads keep working.
      const s = await getSong(b.id);
      await q(`UPDATE songs SET removed = true, updated_at = now() WHERE id = $1`, [s.id]);
      return json({ ok: true });
    }
    case 'restore': {
      const s = await getSong(b.id);
      const m = await one(`SELECT COALESCE(max(position), 0) + 1 AS p FROM songs WHERE NOT removed`);
      await q(`UPDATE songs SET removed = false, position = $2, updated_at = now() WHERE id = $1`, [s.id, m.p]);
      return json({ ok: true });
    }
    case 'upload-url': {
      const s = await getSong(b.id);
      if (!KINDS.includes(b.kind)) throw new HttpError(400, 'Unknown file type.');
      const key = newKey(`songs/${s.id}/${b.kind}`, 'mp3');
      return json({ key, url: await signedPut(key) });
    }
    case 'upload-done': {
      const s = await getSong(b.id);
      if (!KINDS.includes(b.kind)) throw new HttpError(400, 'Unknown file type.');
      const key = String(b.key || '');
      const re = new RegExp(`^songs/${s.id}/${b.kind}-[A-Za-z0-9_-]{24}\\.mp3$`);
      if (!re.test(key)) throw new HttpError(400, 'That upload does not belong to this slot.');
      const head = await headObject(key);
      if (!head || !head.size) throw new HttpError(400, 'The upload did not arrive. Please try again.');
      if (head.size > MAX_BYTES[b.kind]) {
        await deleteObject(key);
        throw new HttpError(400, 'That file is too large.');
      }
      const old = s[COL[b.kind]];
      if (b.kind === 'interlude' || b.kind === 'mastered') {
        await q(
          `UPDATE songs SET ${b.kind}_key = $2, ${b.kind}_name = $3, ${b.kind}_size = $4, ${b.kind}_at = now(), updated_at = now() WHERE id = $1`,
          [s.id, key, str(b.name, 200) || `${b.kind}.mp3`, head.size],
        );
      } else if (b.kind === 'sample') {
        const source = b.source === 'manual' ? 'manual' : 'generated';
        const start = source === 'generated' ? Math.max(0, Number(b.start) || 0) : null;
        const len = source === 'generated' ? Math.min(180, Math.max(5, Number(b.length) || s.sample_length)) : s.sample_length;
        await q(
          `UPDATE songs SET sample_key = $2, sample_source = $3, sample_start = $4, sample_length = $5, updated_at = now() WHERE id = $1`,
          [s.id, key, source, start, len],
        );
      } else {
        // A clip you upload yourself counts as an unmastered placeholder until a real sample is made.
        await q(`UPDATE songs SET placeholder_key = $2, placeholder_unmastered = true, updated_at = now() WHERE id = $1`, [s.id, key]);
      }
      if (old && old !== key) await deleteObject(old);
      return json({ ok: true });
    }
    case 'delete-placeholder': {
      const s = await getSong(b.id);
      await q(`UPDATE songs SET placeholder_key = NULL, updated_at = now() WHERE id = $1`, [s.id]);
      await deleteObject(s.placeholder_key);
      return json({ ok: true });
    }
    case 'delete-sample': {
      const s = await getSong(b.id);
      await q(`UPDATE songs SET sample_key = NULL, sample_source = NULL, updated_at = now() WHERE id = $1`, [s.id]);
      await deleteObject(s.sample_key);
      return json({ ok: true });
    }
    case 'delete-file': {
      // Removes an uploaded interlude or mastered file (for example a test upload).
      // Refused once real customers have bought the song: replace the file instead, so their downloads keep working.
      const s = await getSong(b.id);
      if (b.kind !== 'interlude' && b.kind !== 'mastered') throw new HttpError(400, 'Unknown file type.');
      const key = s[COL[b.kind]];
      if (!key) return json({ ok: true });
      const bought = await one(
        `SELECT count(*)::int AS n FROM order_songs os JOIN orders o ON o.id = os.order_id
          WHERE os.song_id = $1 AND o.status = 'paid' AND NOT o.is_test`,
        [s.id],
      );
      if (bought.n > 0) {
        throw new HttpError(409, 'Customers have bought this song, so this file cannot be deleted. Use Replace… to upload a new version instead.');
      }
      await q(
        `UPDATE songs SET ${b.kind}_key = NULL, ${b.kind}_name = NULL, ${b.kind}_size = NULL, ${b.kind}_at = NULL, updated_at = now() WHERE id = $1`,
        [s.id],
      );
      await deleteObject(key);
      return json({ ok: true });
    }
    case 'file-url': {
      // Lets the admin page play a file or load the mastered song to cut a sample.
      const s = await getSong(b.id);
      if (!KINDS.includes(b.kind)) throw new HttpError(400, 'Unknown file type.');
      const key = s[COL[b.kind]];
      if (!key) throw new HttpError(404, 'No file uploaded yet.');
      if (key.startsWith('static:')) return json({ url: `/${key.slice(7)}` });
      return json({ url: await signedGet(key, { expires: 900, contentType: 'audio/mpeg' }) });
    }
    case 'album-plan': {
      const visible = await storeSongs();
      const album = albumInfo(visible);
      if (!album.sellable) throw new HttpError(409, 'Every song on the store needs its mastered files and a sample before the album zip can be built.');
      const files = [];
      for (let i = 0; i < visible.length; i++) {
        const s = visible[i];
        const folder = folderNameFor(s, i + 1);
        if (s.interlude_key) files.push({ path: `${folder}/${fileNameFor(s, 1)}`, url: await signedGet(s.interlude_key, { expires: 3600 }) });
        files.push({ path: `${folder}/${fileNameFor(s, 2)}`, url: await signedGet(s.mastered_key, { expires: 3600 }) });
      }
      const key = newKey('album/album', 'zip');
      return json({ files, sig: albumSignature(visible), key, uploadUrl: await signedPut(key, { expires: 3600 }) });
    }
    case 'album-done': {
      const key = String(b.key || '');
      if (!/^album\/album-[A-Za-z0-9_-]{24}\.zip$/.test(key)) throw new HttpError(400, 'Unknown zip.');
      const visible = await storeSongs();
      const sig = albumSignature(visible);
      if (b.sig !== sig) {
        await deleteObject(key);
        throw new HttpError(409, 'Songs changed while the zip was being built. It will be rebuilt.');
      }
      const head = await headObject(key);
      if (!head || !head.size) throw new HttpError(400, 'The zip upload did not arrive.');
      const old = await getMeta('album_zip');
      await setMeta('album_zip', { key, sig, built_at: new Date().toISOString(), size: head.size, count: visible.length });
      if (old && old.key && old.key !== key) await deleteObject(old.key);
      return json({ ok: true });
    }
    default:
      throw new HttpError(400, 'Unknown action.');
  }
});

