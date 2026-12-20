// Who is signed in (used by the sign-in page). Does not count as activity.
import { handle, json } from '../../lib/http.js';
import { checkSession } from '../../lib/auth.js';

export const GET = handle(async (request) => {
  const { session, reason } = await checkSession(request);
  if (!session) return json({ error: 'Please log in.', reason }, 401);
  return json({ role: session.role, name: session.name });
});
