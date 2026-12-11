'use strict';
/* HTML for the team, payouts and statements pages, and the page a collaborator's private link opens. */
const { layout, notice, hidden, money, monthLabel, gameUrl, esc } = require('./pages');
const { isDue } = require('./payouts');

const pct = (n) => (Math.round(Number(n) * 100) / 100).toString() + '%';
const amountInput = (c) => (c == null ? '' : (c / 100).toFixed(2));
const date = (iso) => esc(String(iso || '').slice(0, 10));

// One person's fields on the Team form, named "<field>.<suffix>" (their id, or "new" for the row that adds someone).
// The four everyone needs come first; role, joining later, a cap and flat pay fold away under "More".
function memberFields(m, cur, suffix) {
  const n = (k) => ' name="' + k + '.' + suffix + '"';
  const v = m || { name: '', role: '', email: '', share_pct: '', starts: 'first', cap_cents: null, flat_cents: null, flat_when: 'once', joined: null };
  const more = !!(v.role || v.joined || v.cap_cents != null || v.flat_cents);
  return '<div class="row">' +
    '<label class="f">Name<input class="input"' + n('name') + ' value="' + esc(v.name) + '"' + (m ? ' required' : '') + ' maxlength="80" style="width:11rem"></label>' +
    '<label class="f">Email (for statements)<input class="input" type="email"' + n('email') + ' value="' + esc(v.email) + '" maxlength="254" style="width:15rem"></label>' +
    '<label class="f">Share %<input class="input"' + n('share_pct') + ' inputmode="decimal" value="' + esc(v.share_pct === '' ? '' : v.share_pct) + '" placeholder="0" style="width:5.5rem"></label>' +
    '<label class="f">Paid from<select class="input"' + n('starts') + '><option value="first"' + (v.starts === 'first' ? ' selected' : '') + '>The first ' + esc(cur) + ': all revenue received</option>' +
    '<option value="after"' + (v.starts === 'after' ? ' selected' : '') + '>After recoupment: revenue after recoupment</option></select></label></div>' +
    '<details class="more"' + (more ? ' open' : '') + '><summary>More: role, joined later, a cap, flat pay</summary>' +
    '<div class="row" style="margin-top:var(--s-2)">' +
    '<label class="f">Role<input class="input"' + n('role') + ' value="' + esc(v.role) + '" maxlength="80" placeholder="e.g. Composer" style="width:11rem"></label>' +
    '<label class="f">Joined (month, empty = from the start)<input class="input" type="month"' + n('joined') + ' value="' + esc(v.joined || '') + '" data-empty="From the start" placeholder="2026-03" pattern="\\d{4}-\\d{2}" style="width:12rem"></label>' +
    '<label class="f">Cap (' + esc(cur) + ', empty = none)<input class="input"' + n('cap') + ' inputmode="decimal" value="' + amountInput(v.cap_cents) + '" style="width:8rem"></label>' +
    '<label class="f">Flat pay (' + esc(cur) + ')<input class="input"' + n('flat') + ' inputmode="decimal" value="' + amountInput(v.flat_cents) + '" placeholder="0.00" style="width:8rem"></label>' +
    '<label class="f">Flat pay is paid<select class="input"' + n('flat_when') + '><option value="once"' + (v.flat_when === 'once' ? ' selected' : '') + '>Once, upfront</option>' +
    '<option value="monthly"' + (v.flat_when === 'monthly' ? ' selected' : '') + '>Every month</option></select></label></div>' +
    '<p class="muted" style="margin:var(--s-2) 0 0">A cap stops their share once they\'ve been paid that much in total. Flat pay is a fixed fee on top of (or instead of) a share.</p></details>';
}

/** A person's deal in one line, e.g. "10% of all revenue · capped at €5,000.00 · from Mar 2026". */
function dealLine(m, cur) {
  const parts = [];
  if (Number(m.share_pct)) parts.push(pct(m.share_pct) + (m.starts === 'after' ? ' after recoupment' : ' of all revenue'));
  if (m.cap_cents != null && Number(m.share_pct)) parts.push('capped at ' + money(m.cap_cents, cur));
  if (m.flat_cents) parts.push(money(m.flat_cents, cur) + (m.flat_when === 'monthly' ? ' every month' : ' once, upfront'));
  if (m.joined) parts.push('from ' + monthLabel(m.joined));
  return parts.length ? parts.join(' · ') : 'No share or flat pay yet';
}

function teamPage(d) {
  const { studio, csrf, members, settings: s, links, game } = d;
  const G = (r) => gameUrl(game, r);
  const cur = s.currency;
  const total = members.reduce((a, m) => a + Number(m.share_pct), 0);
  const over = total > 100 + 1e-9 ? '<p class="notice err">The shares add up to more than 100%. Check them before you send statements.</p>' : '';
  const head = '<h1 class="h1">Team</h1><p class="muted">The people you pay from this game\'s revenue, and the deal they have.</p>' + notice(d.notice);
  const who = (m) => '<div class="muted">' + (m.role ? esc(m.role) + ' · ' : '') + (m.email ? esc(m.email) : '<span class="pill warn">No email: add one to send statements</span>') + '</div>';
  const recoupText = s.advance_cents ? 'Revenue first pays back ' + money(s.advance_cents, cur) + (s.recoup_flat ? ', plus the one-time flat fees' : '') + '. Shares paid "after recoupment" start once it\'s repaid.'
    : 'Nothing to recoup first: every share starts from the first ' + esc(cur) + '.';

  // Viewers: the team and the deal, read-only
  if (studio.role === 'viewer') {
    return layout('Team', head + '<h2 style="margin-top:var(--s-5)">People <span class="muted" style="font-weight:400">· shares add up to ' + pct(total) + '</span></h2>' + over +
      (members.map((m) => '<section class="panel" style="margin-bottom:var(--s-3)"><div class="person-head" style="margin:0"><div><h3 class="h3">' + esc(m.name) + '</h3>' + who(m) + '</div><div class="b">' + esc(dealLine(m, cur)) + '</div></div></section>').join('') || '<p class="muted">No one yet.</p>') +
      '<section class="panel" style="margin:var(--s-5) 0"><h2>Recoupment</h2><p>' + recoupText + '</p></section>', { studio, csrf, games: d.games, game, tab: 'team' });
  }

  const people = members.map((m) => '<section class="panel person">' +
    '<div class="person-head"><div><h3 class="h3">' + esc(m.name) + '</h3>' + who(m) + '</div>' +
    '<label class="check remove"><input type="checkbox" name="remove.' + m.id + '" value="1"> Remove from the team</label></div>' +
    memberFields(m, cur, m.id) + '</section>').join('');
  const addRow = '<section class="panel person new"><h3 class="h3">' + (members.length ? 'Add a person' : 'Add the first person you pay') + '</h3>' +
    '<p class="muted">' + (members.length ? 'Fill this in to add someone, or leave it empty.' : 'Anyone who gets a share of ' + esc(game.name) + '\'s revenue or a flat fee: a composer, an artist, a co-developer. You can change everything later.') + '</p>' +
    memberFields(null, cur, 'new') + '</section>' +
    '<details class="more-people"><summary>Add more people at once</summary>' +
    ['new2', 'new3', 'new4', 'new5'].map((k) => '<section class="panel person new"><h3 class="h3">Another person</h3>' + memberFields(null, cur, k) + '</section>').join('') + '</details>';
  const deal = '<section class="panel" style="margin-top:var(--s-5)"><h2>Recoupment <span class="muted" style="font-weight:400">· optional</span></h2>' +
    '<div class="row"><label class="f">Amount to recoup first (' + esc(cur) + ')<input class="input" name="advance" inputmode="decimal" value="' + amountInput(s.advance_cents) + '" placeholder="0.00" style="width:10rem"></label>' +
    '<label class="check" style="padding-bottom:10px"><input type="checkbox" name="recoup_flat" value="1"' + (s.recoup_flat ? ' checked' : '') + '> Recoup one-time flat fees too</label></div>' +
    '<p class="muted" style="margin:var(--s-3) 0 0">Only if someone is paid "after recoupment": revenue first pays back this amount (e.g. your own investment or an advance), and their share starts once it\'s repaid. Shares of all revenue aren\'t affected.</p></section>';
  const save = '<div class="savebar"><button class="btn btn-primary" type="submit">Save team</button>' +
    '<span class="muted">Saves every change on this page at once.' + (members.length ? ' "Remove from the team" also deletes that person\'s sent statements and private link.' : '') + '</span></div>';

  // Private links aren't edits: each has its own small button, outside the team form
  const linkList = members.length ? '<section class="panel" style="margin-top:var(--s-6)"><h2>Private statements links</h2>' +
    '<p class="muted">Each person\'s own page with their sent statements and nothing else. Only they should have it.</p>' +
    members.map((m) => {
      const link = links[m.id];
      return '<details class="linkrow"><summary>' + esc(m.name) + '</summary>' + (link
        ? '<input class="input" readonly value="' + esc(link) + '" style="width:100%;max-width:36rem;margin-top:var(--s-2)" aria-label="Private link for ' + esc(m.name) + '">' +
          '<form method="post" action="' + G('/team/' + m.id + '/link') + '" style="margin-top:var(--s-2)">' + hidden(csrf) + '<button class="btn btn-sm" type="submit">Make a new link (the old one stops working)</button></form>'
        : '<p class="muted" style="margin:var(--s-2) 0">Dioba makes the link when you first send ' + esc(m.name) + ' a statement.</p>' +
          '<form method="post" action="' + G('/team/' + m.id + '/link') + '">' + hidden(csrf) + '<button class="btn btn-sm" type="submit">Make the link now</button></form>') + '</details>';
    }).join('') + '</section>' : '';
  const next = members.length ? '<div class="next-steps"><a class="btn btn-sm" href="' + G('/payouts') + '">Next: payouts and statements →</a></div>' : '';

  return layout('Team', head +
    '<form method="post" action="' + G('/team/save') + '" class="teamform">' + hidden(csrf) +
    '<h2 style="margin-top:var(--s-5)">People <span class="muted" style="font-weight:400">· shares add up to ' + pct(total) + '</span></h2>' + over +
    people + addRow + deal + save + '</form>' + next + linkList,
  { studio, csrf, games: d.games, game, tab: 'team' });
}

function statusPill(sent, changed, joins) {
  if (joins) return '<span class="pill">Joins ' + monthLabel(joins) + '</span>';
  if (!sent) return '<span class="pill">Draft</span>';
  if (changed) return '<span class="pill warn">Changed since sent</span>';
  return sent.paid_at ? '<span class="pill ok">Paid ' + date(sent.paid_at) + '</span>' : '<span class="pill ok">Sent ' + date(sent.sent_at) + '</span>';
}

function payoutsPage(d) {
  const { studio, csrf, calc: c, sent } = d;
  const game = c.game, G = (r) => gameUrl(game, r);
  const cur = c.settings.currency;
  let body = '<h1 class="h1">Payouts and statements</h1><p class="muted">Calculated from the revenue on the Revenue page and the deal on the Team page, with the same rules as the free calculator.</p>' + notice(d.notice);
  if (!c.members.length) return layout('Payouts', body + '<p class="panel muted" style="margin-top:var(--s-5)">Add the people you pay on the <a href="' + G('/team') + '">Team</a> page first.</p>', { studio, csrf, games: d.games, game, tab: 'payouts' });
  if (!c.months.length) return layout('Payouts', body + '<p class="panel muted" style="margin-top:var(--s-5)">No revenue yet. Add a month by hand or import a sales report on the <a href="' + G('') + '">Revenue</a> page, or connect Steam on the <a href="/studio/">Studio</a> page.</p>', { studio, csrf, games: d.games, game, tab: 'payouts' });

  const r = c.result;
  const head = '<tr><th>Month</th><th>Revenue</th><th>Recouped</th><th>Left to recoup</th>' + c.members.map((m) => '<th>' + esc(m.name) + '</th>').join('') + '<th>Studio keeps</th><th>Statements</th></tr>';
  const waiting = [];                                    // months with statements not sent yet, or changed since
  const rows = c.months.map((mr, i) => {
    const m = r.months[i];
    let sentN = 0, changedN = 0, paidN = 0, dueN = 0;
    c.members.forEach((who, j) => {
      const s = sent[who.id + '|' + mr.month], total = Math.round(m.payouts[j].total * 100);
      const changed = !!s && s.total_cents !== total;
      if (s) { sentN++; if (changed) changedN++; if (s.paid_at) paidN++; }
      if (isDue(m.payouts[j].joined === false, !!s, changed, total, who.share_pct, Math.round(m.revenue * 100))) dueN++;
    });
    if (dueN) waiting.push(mr.month);
    const state = changedN ? '<span class="pill warn">' + changedN + ' changed</span>'
      : !sentN && !dueN ? '<span class="pill">Nothing to pay</span>'
      : !sentN ? '<span class="pill">Draft</span>'
      : '<span class="pill ' + (dueN ? 'warn' : 'ok') + '">' + sentN + ' sent' + (dueN ? ', ' + dueN + ' to send' : '') + (paidN ? ', ' + paidN + ' paid' : '') + '</span>';
    return '<tr><td class="b"><a href="' + G('/payouts/' + mr.month) + '">' + monthLabel(mr.month) + '</a></td><td>' + money(Math.round(m.revenue * 100), cur) + '</td><td>' + money(Math.round(m.recouped * 100), cur) + '</td><td>' + money(Math.round(m.leftToRecoup * 100), cur) + '</td>' +
      m.payouts.map((p) => '<td>' + (p.joined === false ? '<span class="muted" title="Not on the team yet">—</span>' : money(Math.round(p.total * 100), cur)) + '</td>').join('') + '<td>' + money(Math.round(m.studio * 100), cur) + '</td>' +
      '<td>' + state + ' <a href="' + G('/payouts/' + mr.month) + '">' + (dueN ? 'Review and send' : 'Open') + '</a></td></tr>';
  }).reverse().join('');
  const totals = '<tr class="total"><td>Total</td><td>' + money(Math.round(r.totals.revenue * 100), cur) + '</td><td></td><td></td>' +
    r.totals.allPerPerson.map((x) => '<td>' + money(Math.round(x * 100), cur) + '</td>').join('') + '<td>' + money(Math.round(r.totals.studio * 100), cur) + '</td><td></td></tr>';
  const upfront = r.upfrontTotal ? '<p class="muted">One-time flat fees paid upfront: ' + c.members.map((m, j) => r.upfront[j] ? esc(m.name) + ' ' + money(Math.round(r.upfront[j] * 100), cur) : '').filter(Boolean).join(', ') + '. They\'re included in the totals.</p>' : '';
  const newest = waiting[waiting.length - 1];
  if (studio.role !== 'viewer') body += newest
    ? '<div class="notice">' + (waiting.length === 1 ? monthLabel(newest) + ' has statements to check and send.' : waiting.length + ' months have statements to check and send; the newest is ' + monthLabel(newest) + '.') +
      ' <a class="btn btn-primary btn-sm" href="' + G('/payouts/' + newest) + '" style="margin-left:var(--s-2)">Check and send ' + monthLabel(newest) + '</a></div>'
    : '<p class="notice">Every month\'s statements are sent. New months appear here as revenue comes in.</p>';
  body += (r.totals.overAllocated ? '<p class="notice err">The shares add up to more than 100%. Check the Team page before you send statements.</p>' : '') + upfront +
    '<div class="wrap" style="margin-top:var(--s-4)"><table>' + head + rows + totals + '</table></div>';
  return layout('Payouts', body, { studio, csrf, games: d.games, game, tab: 'payouts' });
}

function monthPage(d) {
  const { studio, csrf, view: v, today } = d;
  const game = v.calc.game, G = (r) => gameUrl(game, r);
  const cur = v.calc.settings.currency;
  const m = v.row;
  const toSend = v.people.filter((p) => p.due && p.member.email);
  const noEmail = v.people.filter((p) => p.due && !p.member.email);
  const rows = v.people.map((p) => {
    const st = p.statement, who = p.member;
    // Marking paid sits on its own line under the person, so the table fits without scrolling
    const paidForm = p.notYet || !p.sent || p.changed ? ''
      : p.sent.paid_at
        ? '<form method="post" action="' + G('/payouts/' + v.month + '/paid/' + who.id) + '" class="paidform">' + hidden(csrf) + '<input type="hidden" name="undo" value="1">' +
          '<span class="muted">' + (p.sent.paid_method ? 'Paid by ' + esc(p.sent.paid_method) : 'Marked paid') + '.</span><button class="btn btn-sm" type="submit">Undo</button></form>'
        : '<form method="post" action="' + G('/payouts/' + v.month + '/paid/' + who.id) + '" class="paidform">' + hidden(csrf) +
          '<span class="lbl">Mark as paid</span>' +
          '<input class="input n" name="method" placeholder="How, e.g. Bank transfer" maxlength="60" aria-label="How ' + esc(who.name) + ' was paid">' +
          '<input class="input d" type="date" name="paid_at" value="' + esc(today) + '" required aria-label="Date paid">' +
          (who.email ? '<label class="check" title="Email ' + esc(who.name) + ' that this statement is paid"><input type="checkbox" name="notify" value="1" checked> Email ' + esc(who.name) + '</label>' : '') +
          '<button class="btn btn-sm" type="submit">Mark paid</button></form>';
    return '<tr' + (paidForm ? ' class="has-sub"' : '') + '><td class="b">' + esc(who.name) + '<div class="muted" style="font-weight:400">' + (who.email ? esc(who.email) : 'No email') + '</div></td>' +
      '<td>' + (p.notYet ? '<span class="muted">Not on the team yet</span>' : pct(st.sharePct) + ' of ' + money(st.base, cur)) + '</td><td>' + money(st.share, cur) + '</td><td>' + (st.flat ? money(st.flat, cur) : '—') + '</td>' +
      '<td class="b">' + money(st.total, cur) + (p.changed ? '<div class="muted" style="font-weight:400">Sent: ' + money(p.sent.total_cents, cur) + '</div>' : '') + '</td>' +
      '<td>' + statusPill(p.sent, p.changed, p.notYet && who.joined) + '</td></tr>' + (paidForm ? '<tr class="sub"><td colspan="6">' + paidForm + '</td></tr>' : '');
  }).join('');

  const sendBox = toSend.length
    ? '<section class="panel edit-only" style="margin-top:var(--s-5)"><h2>Send statements</h2>' +
      '<p>Each person below gets an email with their amount for ' + monthLabel(v.month) + ' and their private link. ' + (studio.demo_until ? 'In the demo nothing is emailed.' : 'Replies go to ' + esc(studio.email) + '.') + '</p>' +
      '<ul class="steps">' + toSend.map((p) => '<li>' + esc(p.member.name) + ', ' + esc(p.member.email) + ': <b>' + money(p.statement.total, cur) + '</b>' + (p.changed ? ' (corrected, was ' + money(p.sent.total_cents, cur) + (p.sent.paid_at ? ', which you marked paid: after sending, mark the new amount paid' : '') + ')' : '') + '</li>').join('') + '</ul>' +
      '<form method="post" action="' + G('/payouts/' + v.month + '/send') + '">' + hidden(csrf) +
      '<label class="f" style="flex-direction:row;align-items:center;gap:8px;font-weight:400;margin-bottom:var(--s-3)"><input type="checkbox" name="confirm" value="1" required> I checked these amounts</label>' +
      '<button class="btn btn-primary" type="submit">Send ' + toSend.length + ' statement' + (toSend.length === 1 ? '' : 's') + '</button></form></section>'
    : '<p class="notice' + (noEmail.length ? ' warn' : '') + '">' + (noEmail.length ? 'Nothing can be sent yet: add an email for ' + noEmail.map((p) => esc(p.member.name)).join(', ') + ' on the <a href="' + G('/team') + '">Team</a> page.'
      : v.people.some((p) => p.sent) ? 'Every statement for this month is sent.' : 'There is nothing to send for this month.') + '</p>';

  return layout(monthLabel(v.month), '<p class="muted"><a href="' + G('/payouts') + '">Payouts</a> / ' + monthLabel(v.month) + '</p>' +
    '<h1 class="h1">' + monthLabel(v.month) + '</h1>' + notice(d.notice) +
    '<p class="muted">Revenue ' + money(Math.round(m.revenue * 100), cur) + ' · recouped ' + money(Math.round(m.recouped * 100), cur) +
    ' · left to recoup ' + money(Math.round(m.leftToRecoup * 100), cur) + ' · after recoupment ' + money(Math.round(m.available * 100), cur) + '</p>' +
    '<div class="wrap" style="margin-top:var(--s-4)"><table><tr><th>Person</th><th>Share</th><th>Rev share</th><th>Flat pay</th><th>Total</th><th>Statement</th></tr>' + rows + '</table></div>' +
    (noEmail.length && toSend.length ? '<p class="muted" style="margin-top:var(--s-3)">No email for ' + noEmail.map((p) => esc(p.member.name)).join(', ') + ', so no statement can be sent to them. Add it on the <a href="' + G('/team') + '">Team</a> page.</p>' : '') +
    sendBox, { studio, csrf, games: d.games, game, tab: 'payouts' });
}

/**
 * A collaborator's private page (no login: the link is the key). opts.token: their link, for the per-statement pages.
 * opts.month: just that statement; opts.year: that year's summary and statements. Both print as clean pages.
 */
function collaboratorPage(d, opts = {}) {
  const { studio, game, member } = d;
  const base = '/studio/s/' + esc(opts.token || '');
  const statements = d.statements.filter((s) => (!opts.month || s.month === opts.month) && (!opts.year || s.month.startsWith(opts.year + '-')));
  const single = !!(opts.month || opts.year);
  const years = require('./payouts').yearSummary(statements);
  const summary = !statements.length || opts.month ? '' : '<section class="panel" style="margin-bottom:var(--s-5)"><h2>' + (opts.year ? 'Your ' + esc(opts.year) + ' at a glance' : 'Per year') + '</h2>' +
    '<p class="muted">For your own records and your tax return: the totals of the statements ' + esc(studio.name) + ' sent you, by the month they cover.</p>' +
    '<div class="wrap"><table><tr><th>Year</th><th>Statements</th><th>Total</th><th>Marked paid</th><th>Not marked paid yet</th>' + (opts.year ? '' : '<th class="no-print"></th>') + '</tr>' +
    years.map((y) => '<tr><td class="b">' + esc(y.year) + '</td><td>' + y.count + '</td><td>' + money(y.total, y.currency) + '</td><td>' + money(y.paid, y.currency) + '</td><td>' + money(y.total - y.paid, y.currency) + '</td>' +
      (opts.year ? '' : '<td class="no-print"><a href="' + base + '/' + esc(y.year) + '">Print the year</a></td>') + '</tr>').join('') + '</table></div></section>';
  const cards = statements.map((s) => {
    const x = s.detail, cur = x.currency;
    return '<section class="panel statement" style="margin-bottom:var(--s-4)"><div class="row" style="justify-content:space-between;align-items:baseline">' +
      '<h2 style="margin:0">' + monthLabel(s.month) + '</h2><span class="b" style="font-size:1.3rem">' + money(x.total, cur) + '</span></div>' +
      '<div class="wrap" style="margin-top:var(--s-3)"><table>' +
      '<tr><td>Revenue the studio received</td><td>' + money(x.revenue, cur) + '</td></tr>' +
      (x.recouped ? '<tr><td>Recouped first</td><td>' + money(x.recouped, cur) + '</td></tr>' : '') +
      (x.leftToRecoup ? '<tr><td>Still to recoup after this month</td><td>' + money(x.leftToRecoup, cur) + '</td></tr>' : '') +
      '<tr><td>Your share: ' + pct(x.sharePct) + ' of ' + (x.starts === 'after' ? 'revenue after recoupment' : 'all revenue received') + ' (' + money(x.base, cur) + ')</td><td>' + money(x.share, cur) + '</td></tr>' +
      (x.flat ? '<tr><td>Flat pay</td><td>' + money(x.flat, cur) + '</td></tr>' : '') +
      '<tr class="total"><td>Total for ' + monthLabel(s.month) + '</td><td>' + money(x.total, cur) + '</td></tr>' +
      '<tr><td>Paid to you so far, this month included</td><td>' + money(x.paidSoFar, cur) + '</td></tr>' +
      (x.cap != null ? '<tr><td>Left before your cap of ' + money(x.cap, cur) + '</td><td>' + money(x.capLeft || 0, cur) + '</td></tr>' : '') +
      (x.upfront ? '<tr><td>One-time fee paid upfront (not in this month\'s total)</td><td>' + money(x.upfront, cur) + '</td></tr>' : '') +
      '</table></div><p class="muted" style="margin:var(--s-3) 0 0">Sent ' + date(s.sent_at) + (s.paid_at ? ' · <b>paid ' + date(s.paid_at) + '</b>' + (s.paid_method ? ' (' + esc(s.paid_method) + ')' : '') : ' · not marked paid yet') +
      (single || !opts.token ? '' : ' · <a class="no-print" href="' + base + '/' + esc(s.month) + '">Print or save as PDF</a>') + '</p></section>';
  }).join('');
  if (single) {
    const what = opts.month ? 'Statement for ' + monthLabel(opts.month) : 'Statements for ' + esc(opts.year);
    return layout(what, '<p class="muted no-print"><a href="' + base + '">All your statements</a></p>' +
      '<p class="muted">' + esc(studio.name) + (game ? ' · ' + esc(game.name) : '') + '</p><h1 class="h1">' + what + ': ' + esc(member.name) + '</h1>' +
      '<p class="no-print" style="margin:var(--s-4) 0 var(--s-5)"><button class="btn btn-primary" type="button" data-print>Print or save as PDF</button></p>' +
      summary + cards +
      '<p class="muted" style="margin-top:var(--s-5)">Revenue-share statement' + (opts.year ? 's' : '') + ' from ' + esc(studio.name) + (studio.email ? ' (' + esc(studio.email) + ')' : '') + ', made with Dioba (dioba.app). The studio\'s record of what it owes you, not financial advice.</p>' +
      '<p class="muted no-print">Sharing revenue on your own game? <a href="/calculator/">Work out your team\'s split with the free calculator</a>.</p>' +
      '<script src="/assets/print.js"></script>');
  }
  return layout('Your statements', '<p class="muted">' + esc(studio.name) + (game ? ' · ' + esc(game.name) : '') + '</p><h1 class="h1">Statements for ' + esc(member.name) + '</h1>' +
    '<p class="muted" style="margin-bottom:var(--s-5)">Your revenue-share statements from ' + esc(studio.name) + (game ? ' for ' + esc(game.name) : '') + '. This page is private to you: don\'t share the link. ' + (studio.email ? 'Questions about the numbers: <a href="mailto:' + esc(studio.email) + '">' + esc(studio.email) + '</a>.' : '') + '</p>' +
    summary + (cards || '<p class="panel muted">No statements yet.</p>') +
    '<p class="muted" style="margin-top:var(--s-6)">Calculated with <a href="/">Dioba</a>. Statements are the studio\'s record of what it owes you, not financial advice.</p>' +
    '<p class="muted">Sharing revenue on your own game? <a href="/calculator/">Work out your team\'s split with the free calculator</a>.</p>');
}

module.exports = { teamPage, payoutsPage, monthPage, collaboratorPage };
