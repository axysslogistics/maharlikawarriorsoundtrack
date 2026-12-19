import { handle, json } from '../../lib/http.js';
import { getSession } from '../../lib/auth.js';

export const GET = handle(async (request) => {
  const s = await getSession(request);
  if (!s) return json({ error: 'Please log in.' }, 401);
  return json({ role: s.role, name: s.name });
});
