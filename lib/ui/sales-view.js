// Shared by the owner's Sales tab and the viewer page (copied into both by scripts/build-ui.mjs),
// so both show the same layout and numbers. Read-only: no buttons, inputs or links.
function renderSalesSummary(d) {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const money = (cents) => '$' + (Math.round(cents) / 100).toFixed(2);
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  const sp = d.split;
  return `
    <div class="cards">
      <div class="card"><b>${money(d.total.grossCents)}</b><span>Total sales · ${plural(d.total.orders, 'order')}</span></div>
      <div class="card"><b>${d.albums.sold}</b><span>Albums sold · ${money(d.albums.revenueCents)}</span></div>
      <div class="card"><b>${d.singles.sold}</b><span>Singles sold · ${money(d.singles.revenueCents)}</span></div>
      <div class="card"><b>${d.albums.downloads}</b><span>Album downloads</span></div>
    </div>
    <div class="panel">
      <h2>Revenue split: owed to date</h2>
      <table><tbody>
        <tr><td>Selah Freedom <span class="muted small">(10% of total sales)</span></td><td class="n"><b>${money(sp.selah)}</b></td></tr>
        <tr><td>Graphics 3K <span class="muted small">(20% of total sales)</span></td><td class="n"><b>${money(sp.g3k)}</b></td></tr>
        <tr><td>TD Bank card fees <span class="muted small">(3.5% + $0.15 per order)</span></td><td class="n"><b>${money(sp.fees)}</b></td></tr>
        <tr><td>CrownLuv Entertainment <span class="muted small">(remainder)</span></td><td class="n"><b>${money(sp.crownluv)}</b></td></tr>
        <tr><td class="muted">Total</td><td class="n muted">${money(sp.gross)}</td></tr>
      </tbody></table>
    </div>
    <div class="panel scroll">
      <h2>Per song</h2>
      <table><thead><tr><th>Song</th><th class="n">Singles sold</th><th class="n">Singles revenue</th><th class="n">Single downloads</th></tr></thead>
      <tbody>${d.songs.map((r) => `<tr><td>${esc(r.title)}${r.removed ? ' <span class="badge bad">removed</span>' : ''}</td><td class="n">${r.singles}</td><td class="n">${money(r.revenueCents)}</td><td class="n">${r.downloads}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">No songs yet.</td></tr>'}</tbody></table>
      <p class="small muted">A single includes its interlude. One download = one visit in which the buyer downloaded the song, whether as a zip or as the two MP3s.</p>
    </div>
    <div class="panel scroll">
      <h2>Album</h2>
      <table><thead><tr><th class="n">Albums sold</th><th class="n">Album revenue</th><th class="n">Album downloads</th></tr></thead>
      <tbody><tr><td class="n">${d.albums.sold}</td><td class="n">${money(d.albums.revenueCents)}</td><td class="n">${d.albums.downloads}</td></tr></tbody></table>
      <p class="small muted">One download = one visit in which the buyer downloaded the album, whether as the zip or file by file.</p>
    </div>`;
}
