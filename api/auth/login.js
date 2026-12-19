import { publicPost } from '../../lib/route.js';
import { json, readJson } from '../../lib/http.js';
import { login } from '../../lib/auth.js';

export const POST = publicPost(async (request) => {
  const { username, password } = await readJson(request, 4096);
  const r = await login(request, username, typeof password === 'string' ? password.slice(0, 500) : '');
  return json({ role: r.role, name: r.name }, 200, { 'Set-Cookie': r.cookie });
});
