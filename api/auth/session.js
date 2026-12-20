// Called by every open admin or viewer tab about every 15 seconds.
// Reports activity (clicks, typing, scrolling, or an upload or sample still running) so all of
// that login's tabs and devices stay signed in, and tells the tab whether it is still signed in.
// When the login has been idle for 15 minutes, or someone pressed Log out, this answers 401 and
// the tab goes back to the sign-in page by itself.
import { handle, json, readJson, assertSameOrigin } from '../../lib/http.js';
import { checkSession, IDLE_MIN } from '../../lib/auth.js';

export const POST = handle(async (request) => {
  assertSameOrigin(request);
  const b = await readJson(request);
  const { session, reason, idleLeftSec } = await checkSession(request, { activity: b.activity === true, idleSec: b.idleSec });
  if (!session) return json({ error: 'Signed out.', reason }, 401);
  return json({ ok: true, role: session.role, idleLeftSec, idleLimitSec: IDLE_MIN * 60 });
});
