import { publicPost } from '../../lib/route.js';
import { json } from '../../lib/http.js';
import { logout, clearCookie } from '../../lib/auth.js';

export const POST = publicPost(async (request) => {
  await logout(request);
  return json({ ok: true }, 200, { 'Set-Cookie': clearCookie() });
});
