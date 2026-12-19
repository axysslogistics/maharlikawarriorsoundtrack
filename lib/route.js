// Route wrappers. Every protected route checks the session on the server first, then
// (for anything that changes data) refuses cross-site requests.
import { handle, assertSameOrigin } from './http.js';
import { requireRole } from './auth.js';

// Master admin only.
export function adminGet(fn) {
  return handle(async (request) => fn(request, await requireRole(request, 'admin')));
}
export function adminPost(fn) {
  return handle(async (request) => {
    const session = await requireRole(request, 'admin');
    assertSameOrigin(request);
    return fn(request, session);
  });
}

// Viewer (read-only) or master admin. There are deliberately no viewer POST routes.
export function viewerGet(fn) {
  return handle(async (request) => fn(request, await requireRole(request, 'viewer', 'admin')));
}

export function publicPost(fn) {
  return handle(async (request) => {
    assertSameOrigin(request);
    return fn(request);
  });
}
