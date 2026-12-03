'use strict';
/* HTML for the admin page (/studio/admin). See lib/admin.js. */
const { layout, notice, hidden, esc, when } = require('./pages');

const day = (iso) => iso ? esc(String(iso).slice(0, 10)) : '<span class="muted">never</span>';

function adminPage(d) {
  const { studio, csrf, accounts, events, shown, noMail } = d;
  const tests = accounts.filter((a) => a.is_test && !a.is_admin).length;
  const act = (a, path, label, cls = 'btn btn-sm') => '<form method="post" action="/studio/admin/accounts/' + Number(a.id) + path + '">' + hidden(csrf) + '<button class="' + cls + '" type="submit">' + label + '</button></form>';

  const rows = accounts.map((a) => {
    const self = a.id === studio.id;
    const del = self ? '' : a.is_test
      ? act(a, '/delete', 'Delete', 'btn btn-sm btn-quiet-danger')
      : '<details class="del"><summary>Delete…</summary><form method="post" action="/studio/admin/accounts/' + Number(a.id) + '/delete">' + hidden(csrf) +
        '<label class="f">Type ' + esc(a.email) + ' to confirm<input class="input" name="confirm" autocomplete="off" required></label><button class="btn btn-danger btn-sm" type="submit">Delete account</button></form></details>';
    return '<tr><td class="l"><span class="b">' + esc(a.name) + '</span>' + (a.is_admin ? ' <span class="pill ok">Admin</span>' : '') + (a.is_test ? ' <span class="pill warn">Test</span>' : '') +
      (self ? ' <span class="muted">(you)</span>' : '') + '<div class="muted">' + esc(a.email) + '</div></td>' +
      '<td>' + day(a.created_at) + '</td><td>' + day(a.last_login) + '</td>' +
      '<td>' + a.games + ' / ' + a.people + ' / ' + a.statements + '</td>' +
      '<td class="l">' + (a.key_hint ? (a.last_error ? '<span class="status bad"><i></i>Error</span>' : '<span class="status ok"><i></i>…' + esc(a.key_hint) + '</span>') : '<span class="muted">No key</span>') + '</td>' +
      '<td class="l"><div class="acts">' + (self ? '' : act(a, '/link', 'Login link')) + (noMail(a.email) ? '' : act(a, '/invite', 'Send invite')) + del + '</div></td></tr>';
  }).join('');

  const shownPanel = shown ? '<section class="panel linkbox" style="margin-top:var(--s-5)"><h2>Login link for ' + esc(shown.name) + '</h2>' +
    '<label class="f">Copy this link<input class="input" readonly value="' + esc(shown.link) + '" style="width:100%"></label>' +
    '<p class="muted" style="margin:var(--s-3) 0 0">Open it in a <b>private window</b> (or another browser): logging in here would log you out of your admin account. It works once, for ' + shown.minutes + ' minutes.</p></section>' : '';

  const addPanel = '<section class="panel"><h2>Add an account</h2><form method="post" action="/studio/admin/accounts">' + hidden(csrf) +
    '<div class="row"><label class="f">Studio name<input class="input" name="name" required maxlength="80" placeholder="e.g. Moth Games" style="width:14rem"></label>' +
    '<label class="f">Email<input class="input" type="email" name="email" maxlength="254" placeholder="lead@studio.com" style="width:16rem;max-width:100%"></label></div>' +
    '<div class="checks"><label><input type="checkbox" name="test" value="1" checked> Test account <span class="muted">(email optional: one is made up if empty)</span></label>' +
    '<label><input type="checkbox" name="sample" value="1" checked> Fill it with a sample game, 6 months of revenue and 3 people <span class="muted">(their statements go to your email)</span></label>' +
    '<label><input type="checkbox" name="invite" value="1"> Email them an invite with a login link (works for ' + d.inviteHours / 24 + ' days)</label></div>' +
    '<p style="margin:var(--s-4) 0 0"><button class="btn btn-primary btn-sm" type="submit">Add account</button></p></form></section>';

  const helpPanel = '<section class="panel"><h2>Testing an account</h2><ol class="steps">' +
    '<li>Add a test account with sample data.</li><li>Press <b>Login link</b> next to it and open the link in a private window.</li>' +
    '<li>Try everything as that studio: revenue, team, payouts, sending statements.</li><li>When you\'re done, delete it, or all test accounts at once below.</li></ol>' +
    '<p class="muted" style="margin:0">Beta sign-ups and licence keys are on the <a href="/admin">sign-ups admin page</a>.</p></section>';

  const log = events.length ? '<div class="wrap"><table><tr><th>When</th><th class="l">Who</th><th class="l">What</th></tr>' +
    events.map((e) => '<tr><td>' + when(e.at) + '</td><td class="l muted">' + esc(e.who) + '</td><td class="l">' + esc(e.what) + '</td></tr>').join('') + '</table></div>'
    : '<p class="panel muted">Nothing yet.</p>';

  return layout('Admin', '<h1 class="h1">Admin</h1><p class="muted">Dioba Sync beta accounts. Only admins can see this page.</p>' + notice(d.notice) + shownPanel +
    '<div class="grid">' + addPanel + helpPanel + '</div>' +
    '<h2>Accounts (' + accounts.length + ')</h2>' +
    '<div class="wrap"><table class="accounts"><tr><th class="l">Studio</th><th>Created</th><th>Last login</th><th>Games / people / sent</th><th class="l">Steam</th><th class="l"></th></tr>' + rows + '</table></div>' +
    (tests ? '<details class="panel danger" style="margin-top:var(--s-5)"><summary class="b" style="cursor:pointer">' + (tests === 1 ? 'Delete the test account' : 'Delete all ' + tests + ' test accounts') + '</summary>' +
      '<form method="post" action="/studio/admin/tests/delete" class="row" style="margin-top:var(--s-3)">' + hidden(csrf) +
      '<label class="f">Type DELETE to confirm<input class="input" name="confirm" autocomplete="off" style="width:10rem"></label><button class="btn btn-danger btn-sm" type="submit">Delete test accounts</button></form></details>' : '') +
    '<h2 style="margin-top:var(--s-6)">Recent admin actions</h2>' + log,
  { studio, csrf, admin: true });
}

module.exports = { adminPage };
