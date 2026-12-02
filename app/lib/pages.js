'use strict';
/* HTML for the studio web app. Everything a person typed goes through esc(). Styles come from the site's tokens.css. */

const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (cents, cur) => (cents < 0 ? '-' : '') + esc(cur) + (Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd = (n) => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const monthLabel = (ym) => ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+ym.slice(5, 7) - 1] + ' ' + ym.slice(0, 4);
const hidden = (csrf) => '<input type="hidden" name="csrf" value="' + esc(csrf) + '">';

const STYLE = `
  .app { padding: var(--s-6) 0 var(--s-8); }
  .app h1 { margin: 0 0 var(--s-2); }
  .app h2 { font-size: 1.15rem; margin: 0 0 var(--s-3); }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: var(--s-5); margin: var(--s-6) 0; }
  .panel { background: var(--surface); border: 1px solid var(--line); border-radius: var(--r-lg); padding: var(--s-5); }
  .panel p { margin: 0 0 var(--s-3); }
  .muted { color: var(--ink-soft); font-size: var(--t-small); }
  .notice { background: #E6F1F1; border: 1px solid #BFDCDC; border-radius: var(--r-md); padding: var(--s-3) var(--s-4); margin: var(--s-4) 0; }
  .notice.err { background: #FBEDEB; border-color: #E8C3BD; color: var(--error); }
  .status { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; }
  .status i { width: 8px; height: 8px; border-radius: 50%; background: var(--line); }
  .status.ok i { background: var(--primary); } .status.bad i { background: var(--error); }
  .row { display: flex; flex-wrap: wrap; gap: var(--s-3); align-items: flex-end; }
  label.f { display: flex; flex-direction: column; gap: 4px; font-size: var(--t-small); font-weight: 600; }
  label.f input { font-weight: 400; }
  .wide input { min-width: 20rem; }
  .wrap { overflow-x: auto; background: var(--surface); border: 1px solid var(--line); border-radius: var(--r-lg); }
  table { width: 100%; border-collapse: collapse; font-size: .92rem; }
  th, td { text-align: right; padding: 8px 12px; border-bottom: 1px solid var(--rule); white-space: nowrap; }
  th:first-child, td:first-child { text-align: left; }
  th { font-size: .78rem; color: var(--ink-soft); font-weight: 600; }
  tr:last-child td { border-bottom: none; }
  td input { width: 6.5rem; min-height: 34px; text-align: right; }
  td input.s { width: 4.5rem; }
  .b { font-weight: 700; }
  .danger { border-color: #E8C3BD; }
  .btn-danger { background: var(--error); border-color: var(--error); color: #fff; }
  .btn-danger:hover { background: #8B2F23; border-color: #8B2F23; color: #fff; }
  .steps { margin: 0 0 var(--s-4); padding-left: 1.2rem; }
  .steps li { padding: 2px 0; }
  code { background: var(--paper); border: 1px solid var(--rule); border-radius: 4px; padding: 1px 5px; }
  .tabs { display: flex; gap: var(--s-1); border-bottom: 1px solid var(--line); margin: 0 0 var(--s-5); overflow-x: auto; }
  .tabs a { padding: 10px 14px; color: var(--ink-soft); text-decoration: none; font-weight: 600; border-bottom: 2px solid transparent; margin-bottom: -1px; white-space: nowrap; }
  .tabs a:hover { color: var(--ink); }
  .tabs a[aria-current="page"] { color: var(--ink); border-bottom-color: var(--primary); }
  .pill { display: inline-block; font-size: .75rem; font-weight: 600; padding: 2px 8px; border-radius: 999px; background: var(--paper); border: 1px solid var(--line); }
  .pill.ok { background: #E6F1F1; border-color: #BFDCDC; } .pill.warn { background: #FFF4E0; border-color: #F0D29B; }
  td select { min-height: 34px; }
  td input.m { width: 11rem; text-align: left; } td input.n { width: 8rem; text-align: left; }
  .total td { font-weight: 700; border-top: 2px solid var(--line); }
  @media (max-width: 860px) { .grid { grid-template-columns: 1fr; } .wide input { min-width: 0; width: 100%; } }
`;

function layout(title, body, opts = {}) {
  const nav = opts.studio
    ? '<nav class="site-nav" aria-label="Account"><span class="muted">' + esc(opts.studio.name) + '</span>' +
      '<form method="post" action="/studio/logout" style="margin:0">' + hidden(opts.csrf) + '<button class="btn btn-sm" type="submit">Log out</button></form></nav>'
    : '<nav class="site-nav" aria-label="Main"><a class="nav-link" href="/sync.html">How Dioba Sync works</a></nav>';
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="robots" content="noindex"><title>' + esc(title) + ' | Dioba</title>' +
    '<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/assets/tokens.css"><style>' + STYLE + '</style></head>' +
    '<body><div class="container"><header class="site-header"><a class="wordmark" href="/studio/"><img src="/assets/logo.svg" alt="Dioba" width="318" height="92"></a>' + nav + '</header>' +
    '<main class="app">' + (opts.studio && opts.tab ? tabs(opts.tab) : '') + body + '</main></div></body></html>';
}

function tabs(active) {
  return '<nav class="tabs" aria-label="Sections">' + [['revenue', 'Revenue', '/studio/'], ['team', 'Team', '/studio/team'], ['payouts', 'Payouts and statements', '/studio/payouts']]
    .map((t) => '<a href="' + t[2] + '"' + (t[0] === active ? ' aria-current="page"' : '') + '>' + t[1] + '</a>').join('') + '</nav>';
}

function notice(n) {
  if (!n) return '';
  return '<p class="notice' + (n.error ? ' err' : '') + '" role="status">' + esc(n.text) + '</p>';
}

function loginPage(n) {
  return layout('Log in', '<div style="max-width:30rem">' +
    '<h1 class="h1">Log in to Dioba Sync</h1>' +
    '<p class="lead" style="margin-bottom:var(--s-5)">Enter the email you reserved your beta spot with. We\'ll send you a login link; there\'s no password.</p>' + notice(n) +
    '<form method="post" action="/studio/login" class="panel"><label class="f">Email<input class="input" type="email" name="email" required autocomplete="email" maxlength="254"></label>' +
    '<p style="margin:var(--s-4) 0 0"><button class="btn btn-primary" type="submit">Email me a login link</button></p></form></div>');
}

function checkEmailPage() {
  return layout('Check your email', '<div style="max-width:32rem"><h1 class="h1">Check your email</h1>' +
    '<p class="lead">If that address has a Dioba Sync account, a login link is on its way. It works once, for 15 minutes.</p>' +
    '<p class="muted" style="margin-top:var(--s-4)">Not there after a few minutes? Check spam, or email <a href="mailto:hello@dioba.app">hello@dioba.app</a>.</p></div>');
}

function confirmLoginPage(token) {
  return layout('Log in', '<div style="max-width:30rem"><h1 class="h1">Log in to Dioba Sync</h1>' +
    '<form method="post" action="/studio/auth" class="panel"><input type="hidden" name="token" value="' + esc(token) + '">' +
    '<p>Press the button to finish logging in on this device.</p><button class="btn btn-primary" type="submit">Log in</button></form></div>');
}

function messagePage(title, text, link) {
  return layout(title, '<div style="max-width:32rem"><h1 class="h1">' + esc(title) + '</h1><p class="lead" style="margin-bottom:var(--s-5)">' + esc(text) + '</p>' +
    (link ? '<a class="btn btn-primary" href="' + esc(link[1]) + '">' + esc(link[0]) + '</a>' : '') + '</div>');
}

function dashboardPage(d) {
  const { studio, csrf, key, state, lastRun, syncing, settings: s, revenue, serverIp } = d;
  const cur = s.currency;
  let steamPanel;
  if (key) {
    const ok = state && state.last_ok_at && !state.last_error;
    steamPanel = '<h2>Steam</h2><p><span class="status ' + (state && state.last_error ? 'bad' : ok ? 'ok' : '') + '"><i></i>' +
      (state && state.last_error ? 'Last sync failed' : ok ? 'Connected' : 'Connected, not synced yet') + '</span></p>' +
      '<p class="muted">Key ending in <code>' + esc(key.key_hint) + '</code>. ' +
      (state && state.last_ok_at ? 'Last successful sync: ' + esc(state.last_ok_at.replace('T', ' ').replace('Z', ' UTC')) + '.' : '') + '</p>' +
      (state && state.last_error ? '<p class="notice err">' + esc(state.last_error) + '</p>' : '') +
      (lastRun ? '<p class="muted">Last run: ' + esc(lastRun.status) + ', ' + lastRun.dates + ' day(s), ' + lastRun.rows + ' sales rows.</p>' : '') +
      '<div class="row"><form method="post" action="/studio/sync">' + hidden(csrf) + '<button class="btn btn-primary btn-sm" type="submit"' + (syncing ? ' disabled' : '') + '>' + (syncing ? 'Syncing…' : 'Sync now') + '</button></form>' +
      '<details><summary class="muted" style="cursor:pointer;padding:8px 0">Replace the key</summary>' + keyForm(csrf, serverIp, true) + '</details></div>' +
      '<p class="muted" style="margin-top:var(--s-3)">Dioba also syncs every morning by itself.</p>';
  } else {
    steamPanel = '<h2>Connect Steam</h2>' + keyForm(csrf, serverIp, false);
  }

  const revRows = revenue.map((r) => '<tr><td class="b">' + monthLabel(r.month) + '</td><td>' + usd(r.steamUsd) + '</td>' +
    '<td><form id="m' + r.month + '" method="post" action="/studio/revenue/' + r.month + '">' + hidden(csrf) + '</form>' +
    '<input form="m' + r.month + '" class="input s" name="steam_cut_pct" inputmode="decimal" value="' + (r.cutIsDefault ? '' : esc(r.cut)) + '" placeholder="' + esc(r.cut) + '" aria-label="Steam\'s cut % for ' + monthLabel(r.month) + '"></td>' +
    '<td><input form="m' + r.month + '" class="input s" name="usd_rate" inputmode="decimal" value="' + (r.rateIsDefault ? '' : esc(r.rate)) + '" placeholder="' + esc(r.rate) + '" aria-label="Exchange rate for ' + monthLabel(r.month) + '"></td>' +
    '<td>' + money(r.steamPayoutCents, cur) + '</td>' +
    '<td><input form="m' + r.month + '" class="input" name="other" inputmode="decimal" value="' + (r.otherCents ? (r.otherCents / 100).toFixed(2) : '') + '" placeholder="0.00" aria-label="Other stores for ' + monthLabel(r.month) + '"></td>' +
    '<td><input form="m' + r.month + '" class="input" name="override" inputmode="decimal" value="' + (r.overrideCents != null ? (r.overrideCents / 100).toFixed(2) : '') + '" placeholder="—" aria-label="Amount received for ' + monthLabel(r.month) + '"></td>' +
    '<td class="b">' + money(r.receivedCents, cur) + '</td>' +
    '<td><button form="m' + r.month + '" class="btn btn-sm" type="submit">Save</button></td></tr>').join('');

  return layout('Your studio', '<h1 class="h1">' + esc(studio.name) + '</h1><p class="muted">Logged in as ' + esc(studio.email) + '</p>' + notice(d.notice) +
    '<div class="grid"><section class="panel">' + steamPanel + '</section>' +
    '<section class="panel"><h2>Settings</h2><form method="post" action="/studio/settings">' + hidden(csrf) +
    '<div class="row"><label class="f">Currency<input class="input" name="currency" value="' + esc(s.currency) + '" maxlength="4" style="width:5rem"></label>' +
    '<label class="f">Steam\'s cut %<input class="input" name="steam_cut_pct" value="' + esc(s.steam_cut_pct) + '" inputmode="decimal" style="width:6rem"></label>' +
    '<label class="f">USD to ' + esc(s.currency) + '<input class="input" name="usd_rate" value="' + esc(s.usd_rate) + '" inputmode="decimal" style="width:6rem"></label></div>' +
    '<div class="row" style="margin-top:var(--s-3)"><label class="f">First month<input class="input" name="start_month" value="' + esc(s.start_month) + '" placeholder="2026-01" style="width:7rem"></label>' +
    '<label class="f">Steam app IDs (empty = all)<input class="input" name="apps" value="' + esc(s.apps) + '" placeholder="e.g. 480"></label></div>' +
    '<p style="margin:var(--s-4) 0 0"><button class="btn btn-sm" type="submit">Save settings</button></p></form></section></div>' +
    '<h2>Revenue received</h2><p class="muted">Steam\'s net sales less Steam\'s cut, times the exchange rate, plus other stores. Type a month\'s cut or rate to change only that month, or the amount that actually reached your bank to use it instead.</p>' +
    (revenue.length ? '<div class="wrap"><table><tr><th>Month</th><th>Steam net (USD)</th><th>Steam\'s cut %</th><th>Rate</th><th>Steam payout</th><th>Other stores</th><th>Actually received</th><th>Revenue used</th><th></th></tr>' + revRows + '</table></div>'
      : '<p class="panel muted">No revenue yet. Connect Steam and sync, and your months appear here.</p>') +
    '<p class="muted" style="margin-top:var(--s-6)">Next: add the people you pay on the <a href="/studio/team">Team</a> page; their payouts follow from this revenue.</p>' +
    '<section class="panel danger" style="margin-top:var(--s-6)"><h2>Delete everything</h2><p class="muted">Deletes your account, your Steam key and all sales and settings from Dioba. This can\'t be undone. You can also revoke the key in Steamworks.</p>' +
    '<form method="post" action="/studio/delete" class="row">' + hidden(csrf) + '<label class="f">Type DELETE to confirm<input class="input" name="confirm" autocomplete="off" style="width:10rem"></label><button class="btn btn-danger btn-sm" type="submit">Delete everything</button></form></section>',
  { studio, csrf, tab: 'revenue' });
}

function keyForm(csrf, serverIp, replacing) {
  return (replacing ? '' : '<ol class="steps"><li>In Steamworks, open <b>Users &amp; Permissions &gt; Manage Groups</b> and create a <b>Financial API Group</b>.</li>' +
    '<li>On the group\'s page, under <b>Manage WebAPI Key</b>, add Dioba\'s server address to the allowed IPs: <code>' + esc(serverIp) + '</code></li>' +
    '<li>Paste the group\'s <b>Financial Web API key</b> here. Dioba checks it with Steam, then stores it encrypted.</li></ol>') +
    '<form method="post" action="/studio/steam/key" class="row">' + hidden(csrf) +
    '<label class="f wide">Financial Web API key<input class="input" name="key" required autocomplete="off" spellcheck="false" maxlength="64"></label>' +
    '<button class="btn btn-primary btn-sm" type="submit">' + (replacing ? 'Replace key' : 'Connect Steam') + '</button></form>';
}

module.exports = { layout, notice, hidden, money, monthLabel, loginPage, checkEmailPage, confirmLoginPage, messagePage, dashboardPage, esc };
