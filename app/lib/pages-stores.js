'use strict';
/*
 * HTML for itch.io and the Epic Games Store: their panels on the studio home, the Epic report preview, and a game's
 * "Stores" panel (each store's cut and which products are the game's). Keys are never shown: only their last 4
 * characters. pages.js loads this file lazily (it uses pages.js's helpers too).
 */
const pages = require('./pages');

const { esc, hidden, notice, when, layout, monthLabel } = pages;
const day = (d) => esc(String(d || '').slice(0, 10));

/** An amount in a currency's 1/10,000ths (store_sales), e.g. "$1,234.50" or "EUR 12.00". */
function amount4(v, cur) {
  const n = Number(v || 0) / 10000;
  return (n < 0 ? '-' : '') + (cur === 'USD' ? '$' : esc(cur) + ' ') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
/** itch.io's earnings in cents per currency ({ USD: 5047 }), e.g. "$50.47". */
const earnings = (e) => Object.entries(e || {}).map(([c, cents]) => amount4(Number(cents) * 100, c)).join(' + ') || '$0.00';

/* ---------- Studio home ---------- */

/** The itch.io panel. d.itch = { info (stores.keyInfo), baseline (itch.baseline), syncing, hasData }. */
function itchPanel(d) {
  const { studio, csrf } = d;
  const { info, baseline, syncing, hasData } = d.itch || {};
  const before = baseline ? '<p class="muted">Lifetime earnings on itch.io before Dioba started counting (' + day(baseline.taken_on) + '): ' + earnings(baseline.earnings) +
    (baseline.purchases ? ' from ' + Number(baseline.purchases) + ' purchase(s)' : '') + '. They aren\'t in your revenue: type older months on a game\'s Revenue page if you share them.</p>' : '';
  if (studio.demo_until) {
    return '<h2>itch.io</h2><p>With your own account you connect itch.io once, with an API key, and Dioba saves your itch.io sales every morning.</p>' +
      (hasData ? '<p class="muted">The demo comes with sample itch.io sales instead: see them on <a href="/studio/finance">Finances</a> and each game\'s Revenue page.</p>' : '') + before;
  }
  const how = '<p class="muted" style="margin-top:var(--s-3)">itch.io only tells Dioba each game\'s lifetime earnings, not single sales. Dioba saves them every morning and counts what grew since the day before as that day\'s sales, before itch.io\'s cut (10% unless you changed it on itch.io; set it on each game\'s Revenue page).</p>';
  if (!info) {
    return '<h2>Connect itch.io</h2><ol class="steps"><li>On itch.io, open <a href="https://itch.io/user/settings/api-keys" rel="noopener noreferrer">Settings &gt; API keys</a> and press <b>Generate new API key</b>.</li>' +
      '<li>Paste the key here. Dioba checks it with itch.io, then stores it encrypted.</li></ol>' + keyForm(csrf, false) + how +
      (hasData ? '<p class="muted">itch.io sales saved before you disconnected are still here.</p>' + deleteForm(csrf) : '');
  }
  const ok = info.last_ok_at && !info.last_error;
  const status = syncing ? '<span class="status"><i></i>Syncing…</span>' : info.last_error ? '<span class="status bad"><i></i>Last sync failed</span>'
    : ok ? '<span class="status ok"><i></i>Connected</span>' : '<span class="status"><i></i>Connected, not synced yet</span>';
  return '<h2>itch.io</h2><p>' + status + '</p>' +
    '<p class="muted">Key ending in <code>' + esc(info.key_hint) + '</code>, added ' + day(info.added_at) + '. ' + (info.last_ok_at ? 'Last successful sync: ' + when(info.last_ok_at) + '.' : '') + '</p>' +
    (info.last_error ? '<p class="notice err">' + esc(info.last_error) + '</p>' : '') + before +
    '<div class="row"><form method="post" action="/studio/itch/sync">' + hidden(csrf) + '<button class="btn btn-primary btn-sm" type="submit"' + (syncing ? ' disabled' : '') + '>' + (syncing ? 'Syncing…' : 'Sync now') + '</button></form>' +
    '<details><summary class="muted" style="cursor:pointer;padding:8px 0">Replace the key</summary>' + keyForm(csrf, true) + '</details></div>' +
    '<details class="danger" style="margin-top:var(--s-3)"><summary>Disconnect itch.io</summary><form method="post" action="/studio/itch/disconnect">' + hidden(csrf) +
    '<p class="muted">Dioba deletes the key and stops syncing. You can also revoke the key on itch.io.</p>' +
    '<p><label class="check"><input type="checkbox" name="delete_data" value="1"> Also delete the itch.io sales Dioba saved</label></p>' +
    '<button class="btn btn-danger btn-sm" type="submit">Disconnect</button></form></details>' + how.replace(' style="margin-top:var(--s-3)"', '');
}

function keyForm(csrf, replacing) {
  return '<form method="post" action="/studio/itch/key" class="row">' + hidden(csrf) +
    '<label class="f wide">itch.io API key<input class="input" type="password" name="key" required autocomplete="off" spellcheck="false" maxlength="200"></label>' +
    '<button class="btn btn-primary btn-sm" type="submit">' + (replacing ? 'Replace key' : 'Connect itch.io') + '</button></form>';
}

function deleteForm(csrf) {
  return '<form method="post" action="/studio/itch/disconnect">' + hidden(csrf) + '<input type="hidden" name="delete_data" value="1">' +
    '<button class="btn btn-sm" type="submit">Delete the saved itch.io sales</button></form>';
}

/** The Epic Games Store panel. d.epic = { imports (epic.listImports), hasData }. */
function epicPanel(d) {
  const { studio, csrf } = d;
  const { imports = [], hasData } = d.epic || {};
  const rows = imports.map((i) => '<tr><td class="l">' + esc(i.file_name) + '</td><td>' + day(i.first_date) + (i.last_date && i.last_date !== i.first_date ? ' to ' + day(i.last_date) : '') + '</td>' +
    '<td>' + Number(i.rows != null ? i.rows : i.rows_used || 0) + '</td><td>' + day(i.imported_at) + '</td>' +
    '<td><form method="post" action="/studio/epic/imports/' + Number(i.id) + '/delete">' + hidden(csrf) + '<button class="btn btn-sm btn-quiet" type="submit">Delete</button></form></td></tr>').join('');
  return '<h2>Epic Games Store</h2>' +
    '<p class="muted">Epic has no way for other apps to read your sales, so Dioba can\'t fetch them. Download Epic\'s sales report and import it here instead:</p>' +
    '<ol class="steps"><li>Log in to the Epic Games <b>Developer Portal</b>.</li><li>Open <b>Store Reports &gt; Sales Reports</b>.</li>' +
    '<li>Pick the dates (by day is best) and download the CSV file.</li><li>Upload it here. You see what Dioba read before anything is saved.</li></ol>' +
    (studio.demo_until && hasData && !imports.length ? '<p class="muted">The demo comes with sample Epic sales: see them on <a href="/studio/finance">Finances</a>.</p>' : '') +
    '<form method="post" action="/studio/epic/upload" enctype="multipart/form-data" class="row">' + hidden(csrf) +
    '<label class="f">Epic sales report (CSV, up to 5 MB)<input class="input" type="file" name="file" accept=".csv,.tsv,.txt,text/csv" required style="max-width:100%"></label>' +
    '<button class="btn btn-sm" type="submit">Upload and check</button></form>' +
    (rows ? '<div class="wrap" style="margin-top:var(--s-4)"><table><tr><th class="l">File</th><th>Dates</th><th>Rows</th><th>Imported</th><th></th></tr>' + rows + '</table></div>' : '') +
    '<p class="muted" style="margin-top:var(--s-3)">Importing the same days again replaces them, so a newer report never counts twice. Epic keeps nothing of a game\'s first $1M a year, then 12%: set the cut on each game\'s Revenue page.</p>';
}

/** Both panels, side by side, for the studio home. */
function homePanels(d) {
  return '<div class="grid" style="margin-top:0"><section class="panel" id="itch">' + itchPanel(d) + '</section><section class="panel" id="epic">' + epicPanel(d) + '</section></div>';
}

/* ---------- Epic import: preview ---------- */

const COLS = [['date', 'Date'], ['product', 'Product name'], ['productId', 'Product or offer ID'], ['country', 'Country'], ['platform', 'Platform'],
  ['units', 'Units sold'], ['refundUnits', 'Units refunded'], ['gross', 'Gross sales'], ['refunds', 'Refunds'], ['tax', 'Tax'], ['net', 'Net sales'], ['currency', 'Currency']];

/** Columns from a form or address: col_date=3 ... ('' = none). Unknown or out-of-range values are dropped. */
function colsFrom(f, header) {
  if (!COLS.some(([k]) => f['col_' + k] !== undefined)) return null;
  const out = {};
  for (const [k] of COLS) {
    const v = String(f['col_' + k] == null ? '' : f['col_' + k]);
    out[k] = /^\d{1,4}$/.test(v) && (!header || Number(v) < header.length) ? Number(v) : null;
  }
  return out;
}

/**
 * The preview of an uploaded Epic report: what Dioba read, the columns it used (fixable), and Import.
 * d.pv = epic.preview's result; or d.error (plain words) with d.header / d.cols when the columns didn't work.
 */
function epicPreviewPage(d) {
  const { studio, csrf, games, draft, pv } = d;
  const header = (pv ? pv.header : d.header) || [];
  const cols = (pv ? pv.cols : d.cols) || {};
  const back = '<p class="muted"><a href="/studio/">Studio</a> / Epic Games Store import</p><h1 class="h1">Import Epic sales</h1>';
  const sel = (k) => '<select class="input" name="col_' + k + '"><option value="">(none)</option>' +
    header.map((h, i) => '<option value="' + i + '"' + (cols[k] === i ? ' selected' : '') + '>' + esc(h || 'Column ' + (i + 1)) + '</option>').join('') + '</select>';
  const pickers = !header.length ? '' : '<details class="panel" style="margin-top:var(--s-6)"' + (pv ? '' : ' open') + '><summary style="cursor:pointer;font-weight:600">Columns Dioba used</summary>' +
    '<p class="muted">Epic doesn\'t publish its report\'s columns, so Dioba guesses them from the headings. Fix any that are wrong and press Check again. A date and a net or gross amount are needed.</p>' +
    '<form method="get" action="/studio/epic/drafts/' + Number(draft.id) + '" class="keep"><div class="row">' +
    COLS.map(([k, label]) => '<label class="f">' + esc(label) + sel(k) + '</label>').join('') + '</div>' +
    '<p style="margin:var(--s-4) 0 0"><button class="btn btn-sm" type="submit">Check again</button> <a class="muted" href="/studio/epic/drafts/' + Number(draft.id) + '" style="margin-left:var(--s-3)">Use Dioba\'s guess</a></p></form></details>';
  if (!pv) {
    return layout('Epic import', back + '<p class="muted">' + esc(draft.file_name) + '. Nothing was saved.</p><p class="notice err">' + esc(d.error) + '</p>' + pickers +
      '<p style="margin-top:var(--s-4)">' + (header.length ? '' : '<a class="btn btn-sm" href="/studio/epic/drafts/' + Number(draft.id) + '">Use Dioba\'s guess</a> ') +
      '<a class="btn btn-sm" href="/studio/#epic">Upload another file</a></p>', { studio, csrf, games });
  }
  const currencies = pv.currencies || [...new Set((pv.rows || []).map((r) => r.currency))];
  const cur = currencies.length === 1 ? currencies[0] : 'USD';
  const t = pv.totals || {};
  const summary = '<div class="wrap"><table><tr><th class="l">Dates</th><th>Units</th><th>Gross</th><th>Refunds</th><th>Tax</th><th>Net</th></tr>' +
    '<tr><td class="l">' + day(pv.first) + (pv.last && pv.last !== pv.first ? ' to ' + day(pv.last) : '') + '</td><td>' + Number(t.units || 0) + '</td><td>' + amount4(t.gross4, cur) + '</td>' +
    '<td>' + amount4(t.returns4, cur) + '</td><td>' + amount4(t.tax4, cur) + '</td><td class="b">' + amount4(t.net4, cur) + '</td></tr></table></div>';
  const prods = (pv.products || []).map((p) => '<tr><td class="l">' + esc(p.name) + (p.id !== p.name ? ' <span class="muted">' + esc(p.id) + '</span>' : '') + '</td><td>' + Number(p.units || 0) + '</td><td>' + amount4(p.net4, cur) + '</td></tr>').join('');
  const warnings = (pv.warnings || []).map((w) => '<p class="notice warn">' + esc(w) + '</p>').join('');
  const hiddenCols = COLS.map(([k]) => '<input type="hidden" name="col_' + k + '" value="' + (cols[k] == null ? '' : Number(cols[k])) + '">').join('');
  const rowsN = (pv.rows || []).length;
  return layout('Epic import', back +
    '<p class="muted">' + esc(draft.file_name) + ' · ' + rowsN + ' row(s) read. Nothing is saved until you press Import.</p>' + notice(d.notice) + warnings +
    (currencies.length > 1 ? '<p class="notice warn">The totals below add up amounts in ' + currencies.map(esc).join(', ') + ' as they are. A game\'s revenue uses only USD (with the month\'s rate) and your own currency.</p>' : '') +
    '<h2>What Dioba read</h2>' + summary +
    (prods ? '<h2 style="margin-top:var(--s-5)">Products</h2><div class="wrap"><table><tr><th class="l">Product</th><th>Units</th><th>Net</th></tr>' + prods + '</table></div>' : '') +
    '<form method="post" action="/studio/epic/drafts/' + Number(draft.id) + '/confirm" style="margin-top:var(--s-5)">' + hidden(csrf) + hiddenCols +
    '<p class="muted">Epic sales already imported for these days and products are replaced.</p><button class="btn btn-primary" type="submit">Import ' + rowsN + ' row(s)</button> ' +
    '<a class="muted" href="/studio/#epic" style="margin-left:var(--s-3)">Cancel</a></form>' + pickers,
  { studio, csrf, games });
}

/* ---------- A game's Revenue page ---------- */

/**
 * The game's "Stores" panel: itch.io's and Epic's cut, and which of the studio's products belong to this game.
 * d.stores = { itch: { has, products: [{ id, name }], chosen: [ids] | null }, epic: {...} }.
 */
function gameStoresPanel(d) {
  const { game, csrf, stores: st } = d;
  const shown = ['itch', 'epic'].filter((s) => st && st[s] && st[s].has);
  if (!shown.length) return '';
  const labels = { itch: 'itch.io', epic: 'Epic Games Store' }, cutCol = { itch: 'itch_cut_pct', epic: 'epic_cut_pct' };
  const block = (s) => {
    const x = st[s], chosen = x.chosen || [];
    return '<div style="margin-bottom:var(--s-4)"><h3 style="margin:0 0 var(--s-2)">' + labels[s] + '</h3><input type="hidden" name="' + s + '_sent" value="1">' +
      '<label class="f">' + labels[s] + '\'s cut %<input class="input" name="' + cutCol[s] + '" value="' + esc(game[cutCol[s]]) + '" inputmode="decimal" style="width:6rem"></label>' +
      (x.products.length > 1 || chosen.length ? '<p class="muted" style="margin:var(--s-3) 0 var(--s-2)">This game\'s products (none ticked = all of them):</p>' +
        x.products.map((p) => '<label class="check" style="margin:0 var(--s-4) var(--s-2) 0"><input type="checkbox" name="' + s + '_product" value="' + esc(p.id) + '"' + (chosen.includes(p.id) ? ' checked' : '') + '> ' + esc(p.name) + '</label>').join('')
        : '') + '</div>';
  };
  return '<section class="panel edit-only" id="stores" style="margin-top:var(--s-6)"><h2>Stores</h2>' +
    '<p class="muted">Each store\'s cut, taken off its net sales. With several games, tick the products that are this game\'s, or every game counts all of them.</p>' +
    '<form method="post" action="' + pages.gameUrl(game, '/products') + '">' + hidden(csrf) + shown.map(block).join('') +
    '<button class="btn btn-sm" type="submit">Save stores</button></form>' +
    '<p class="muted" style="margin-top:var(--s-3)">itch.io keeps 10% unless you chose another share on itch.io. Epic keeps nothing of a game\'s first $1M a year, then 12%.</p></section>';
}

/** Notices for the Revenue page: store sales left out (currency) and months that may count twice. */
function storeNotices(d) {
  const labels = { itch: 'itch.io', epic: 'Epic' };
  const skipped = (d.storeSkipped || []).map((x) => labels[x.store] + ' ' + amount4(x.net4, x.currency)).join(', ');
  const overlap = d.storeOverlap || [];
  return (skipped ? '<p class="notice warn">Left out of the revenue: ' + skipped + '. Dioba only converts USD (with the month\'s rate) and ' + esc(d.currency) +
    '. Type those sales into "Other stores" for their months, converted, if they belong here.</p>' : '') +
    (overlap.length ? '<p class="notice warn">Counted twice? ' + [...new Set(overlap.map((o) => monthLabel(o.month)))].join(', ') + ' ha' + (overlap.length === 1 ? 's' : 've') + ' ' +
      [...new Set(overlap.map((o) => labels[o.store]))].join(' and ') + ' sales from Dioba and also an imported report from "' + [...new Set(overlap.map((o) => o.importStore))].map(esc).join('", "') +
      '". Remove that import below if it\'s the same sales.</p>' : '');
}

module.exports = { amount4, itchPanel, epicPanel, homePanels, epicPreviewPage, colsFrom, gameStoresPanel, storeNotices, COLS };
