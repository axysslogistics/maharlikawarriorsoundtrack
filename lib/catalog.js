// Rules for which songs show on the store, which can be sold, and file naming.
import crypto from 'node:crypto';
import { q, getMeta } from './db.js';

export const SONG_PRICE_CENTS = 99;
export const ALBUM_PRICE_CENTS = 1199;
export const ALBUM_ZIP_NAME = 'The Maharlika Warrior Soundtrack.zip';

// Which clip the public hears: a generated/manual sample wins; otherwise the placeholder.
export function publicSampleKey(s) {
  return s.sample_key || s.placeholder_key || null;
}

// Shown on the store: not removed and has something to listen to.
export function isVisible(s) {
  return !s.removed && Boolean(publicSampleKey(s));
}

// Can be bought: visible, mastered song uploaded, and the clip is a real sample (not a placeholder).
export function isSellable(s) {
  return isVisible(s) && Boolean(s.mastered_key) && Boolean(s.sample_key);
}

export async function allSongs() {
  return q(`SELECT * FROM songs ORDER BY removed, position, id`);
}

export async function storeSongs() {
  const rows = await q(`SELECT * FROM songs WHERE NOT removed ORDER BY position, id`);
  return rows.filter(isVisible);
}

export function albumInfo(visible) {
  const count = visible.length;
  return {
    count,
    priceCents: ALBUM_PRICE_CENTS,
    separatelyCents: count * SONG_PRICE_CENTS,
    sellable: count > 0 && visible.every(isSellable),
  };
}

function safeName(t) {
  return String(t || 'Song').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim() || 'Song';
}

export function fileNameFor(song, track) {
  const t = safeName(song.title);
  return track === 1 ? `01 ${t} (Interlude).mp3` : `02 ${t}.mp3`;
}

export function folderNameFor(song, n) {
  return `${String(n).padStart(2, '0')} ${safeName(song.title)}`;
}

// Fingerprint of what the album zip should contain; when it changes, the zip is out of date.
export function albumSignature(visible) {
  const parts = visible.map((s, i) => `${i}:${s.id}:${s.title}:${s.interlude_key || ''}:${s.mastered_key || ''}`);
  return crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);
}

export async function albumZipState(visible) {
  const z = await getMeta('album_zip');
  const sig = albumSignature(visible);
  return { zip: z, current: Boolean(z && z.key && z.sig === sig), sig };
}
