// Viewer (or admin): the read-only counts page.
import { viewerGet } from '../../lib/route.js';
import { html } from '../../lib/http.js';
import { VIEWER_HTML } from '../../lib/ui/pages.js';

export const GET = viewerGet(async () => html(VIEWER_HTML));
