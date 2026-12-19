// Master admin only: the admin page itself. Logged-out visitors and viewers never receive it.
import { adminGet } from '../../lib/route.js';
import { html } from '../../lib/http.js';
import { ADMIN_HTML } from '../../lib/ui/pages.js';

export const GET = adminGet(async () => html(ADMIN_HTML));
