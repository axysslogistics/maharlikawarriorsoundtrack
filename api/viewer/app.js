// Viewer (or admin): the read-only sales page.
import { viewerGet } from '../../lib/route.js';
import { html } from '../../lib/http.js';
import { checkSession } from '../../lib/auth.js';
import { VIEWER_HTML } from '../../lib/ui/pages.js';

export const GET = viewerGet(async (request) => {
  await checkSession(request, { activity: true }); // loading the page counts as activity
  return html(VIEWER_HTML);
});
