// Master admin only: manage view-only sub-users.
import { adminGet, adminPost } from '../../lib/route.js';
import { json, readJson, HttpError, str, int } from '../../lib/http.js';
import { q, one } from '../../lib/db.js';
import { hashPassword, isAdminUsername, endViewerLogins } from '../../lib/auth.js';

function checkPassword(p) {
  if (typeof p !== 'string' || p.length < 10 || p.length > 200) {
    throw new HttpError(400, 'Passwords must be at least 10 characters.');
  }
  return p;
}

export const GET = adminGet(async () => {
  const users = await q(
    `SELECT id, name, username, active, created_at, last_login_at FROM viewers ORDER BY created_at`,
  );
  return json({ users });
});

export const POST = adminPost(async (request) => {
  const b = await readJson(request);
  switch (b.action) {
    case 'create': {
      const name = str(b.name, 80);
      const username = String(b.username || '').trim().toLowerCase();
      if (!name) throw new HttpError(400, 'Enter a name.');
      if (!/^[a-z0-9._-]{3,40}$/.test(username)) {
        throw new HttpError(400, 'Usernames are 3-40 characters: letters, numbers, dot, dash or underscore.');
      }
      if (isAdminUsername(username)) throw new HttpError(400, 'That username is not available.');
      const exists = await one(`SELECT 1 FROM viewers WHERE username = $1`, [username]);
      if (exists) throw new HttpError(409, 'That username is already taken.');
      const hash = await hashPassword(checkPassword(b.password));
      await q(`INSERT INTO viewers (name, username, pass_hash) VALUES ($1, $2, $3)`, [name, username, hash]);
      return json({ ok: true });
    }
    case 'set-active': {
      const id = int(b.id);
      const active = b.active === true;
      const r = await q(`UPDATE viewers SET active = $2 WHERE id = $1 RETURNING id`, [id, active]);
      if (!r.length) throw new HttpError(404, 'User not found.');
      if (!active) { await endViewerLogins(id, 'off'); await q(`DELETE FROM sessions WHERE viewer_id = $1`, [id]); }
      return json({ ok: true });
    }
    case 'reset-password': {
      const id = int(b.id);
      const hash = await hashPassword(checkPassword(b.password));
      const r = await q(`UPDATE viewers SET pass_hash = $2 WHERE id = $1 RETURNING id`, [id, hash]);
      if (!r.length) throw new HttpError(404, 'User not found.');
      await endViewerLogins(id, 'off');
      await q(`DELETE FROM sessions WHERE viewer_id = $1`, [id]);
      return json({ ok: true });
    }
    case 'delete': {
      await endViewerLogins(int(b.id), 'off');
      const r = await q(`DELETE FROM viewers WHERE id = $1 RETURNING id`, [int(b.id)]);
      if (!r.length) throw new HttpError(404, 'User not found.');
      return json({ ok: true });
    }
    default:
      throw new HttpError(400, 'Unknown action.');
  }
});
