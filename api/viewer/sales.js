// Viewer accounts (and the owner): the read-only sales summary, the same numbers as the owner's
// Sales tab. Real purchases only. Totals only: no buyer names or emails, no individual orders,
// no files, no prices to edit, no payment or merchant details.
import { viewerGet } from '../../lib/route.js';
import { json } from '../../lib/http.js';
import { salesSummary } from '../../lib/sales.js';

export const GET = viewerGet(async () => json(await salesSummary({ includeTest: false })));
