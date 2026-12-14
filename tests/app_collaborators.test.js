// Tests for what collaborators get: a page per statement and per year (print or save as PDF), a yearly summary, and
// an email when the studio marks a statement paid. Run: node tests/app_collaborators.test.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { open } = require('../app/lib/db');
const secretLib = require('../app/lib/secret');
const studios = require('../app/lib/studios');
const auth = require('../app/lib/auth');
const games = require('../app/lib/games');
const team = require('../app/lib/team');
const payouts = require('../app/lib/payouts');
const { createApp } = require('../app/server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-collab-'));
secretLib.createSecretFile(path.join(tmp, 'secret.key'));
const secret = secretLib.loadSecret(path.join(tmp, 'secret.key'));
const db = open(path.join(tmp, 'c.db'));
const mails = [];
let failMail = false;
const server = http.createServer(createApp({ db, secret, config: { baseUrl: 'http://localhost' },
  mail: async (m) => { if (failMail) throw new Error('down'); mails.push(m); }, log: { error: () => {} } }));

const id = studios.addStudio(db, 'Moth Games', 'lead@moth.games');
const g = games.list(db, id)[0];
games.rename(db, g, 'Lantern');
// Revenue across a new year: Nov 2025, Dec 2025, Jan 2026
for (const [m, c] of [['2025-11', 100000], ['2025-12', 200000], ['2026-01', 300000]]) {
  db.prepare('INSERT INTO revenue_months (game_id, studio_id, month, override_cents) VALUES (?, ?, ?, ?)').run(g.id, id, m, c);
}
team.add(db, games.get(db, id, g.id), { name: 'Ana', role: 'Composer', email: 'ana@lantern.games', share_pct: '10', starts: 'first' });
team.add(db, games.get(db, id, g.id), { name: 'Iva', role: 'Artist', email: '', share_pct: '5', starts: 'first' });
const ana = db.prepare("SELECT * FROM team_members WHERE name = 'Ana'").get();

let base, me, link;
function req(method, p, { form, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const data = form ? new URLSearchParams(form).toString() : null;
    const r = http.request(base + p, { method, headers: Object.assign({}, data ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(data) } : {}, cookie ? { Cookie: cookie } : {}) }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
const msg = (r) => decodeURIComponent(String(r.headers.location || '')).replace(/\+/g, ' ').replace(/&n=[A-Za-z0-9_-]+/, '');   // without the notice's signature
const G = '/studio/games/' + g.id;

const tests = [];
const test = (n, fn) => tests.push([n, fn]);

test('setup: the studio sends three months of statements', async () => {
  const s = auth.consumeLogin(db, auth.linkFor(db, id));
  me = { cookie: 'dioba_session=' + s.cookie, csrf: db.prepare('SELECT csrf FROM sessions WHERE studio_id = ?').get(id).csrf };
  for (const m of ['2025-11', '2025-12', '2026-01']) {
    const r = await req('POST', G + '/payouts/' + m + '/send', { cookie: me.cookie, form: { csrf: me.csrf, confirm: '1' } });
    assert.match(msg(r), /Sent to Ana/);
  }
  link = mails[0].text.match(/http:\/\/localhost(\/studio\/s\/[A-Za-z0-9_-]+)/)[1];
  mails.length = 0;
});

test('the private page sums each year for the collaborator\'s records, and links a printable page per statement', async () => {
  const r = await req('GET', link);
  assert.strictEqual(r.status, 200);
  assert.match(r.body, /Per year/);
  assert.match(r.body, /<td class="b">2026<\/td><td>1<\/td><td>€300\.00<\/td><td>€0\.00<\/td><td>€300\.00<\/td>/);
  assert.match(r.body, /<td class="b">2025<\/td><td>2<\/td><td>€300\.00<\/td>/);
  assert.ok(r.body.includes('href="' + link + '/2025-12"'), 'a link to print December');
  assert.ok(r.body.includes('href="' + link + '/2025"'), 'a link to print 2025');
});

test('one statement on its own page, with a Print or save as PDF button that works under the CSP', async () => {
  const r = await req('GET', link + '/2025-12');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers['referrer-policy'], 'no-referrer');
  assert.match(r.body, /Statement for Dec 2025: Ana/);
  assert.match(r.body, /€200\.00/); assert.doesNotMatch(r.body, /Nov 2025|Jan 2026/);
  assert.match(r.body, /<button class="btn btn-primary" type="button" data-print>Print or save as PDF<\/button>/);
  assert.match(r.body, /<script src="\/assets\/print\.js"><\/script>/);
  assert.doesNotMatch(r.body.replace(/<script src="[^"]+"><\/script>/g, ''), /<script/);   // no inline code (CSP)
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'assets', 'print.js')));
  const year = await req('GET', link + '/2025');
  assert.match(year.body, /Statements for 2025: Ana/); assert.match(year.body, /Your 2025 at a glance/);
  assert.match(year.body, /Nov 2025/); assert.match(year.body, /Dec 2025/); assert.doesNotMatch(year.body, /Jan 2026/);
  assert.strictEqual((await req('GET', link + '/2024-05')).status, 404);
  assert.strictEqual((await req('GET', link + '/2019')).status, 404);
  assert.strictEqual((await req('GET', '/studio/s/' + 'x'.repeat(32) + '/2025-12')).status, 404);
});

test('marking paid with "Tell them" emails the person; without it, or on undo, nobody is emailed', async () => {
  let r = await req('POST', G + '/payouts/2025-12/paid/' + ana.id, { cookie: me.cookie, form: { csrf: me.csrf, paid_at: '2026-01-10', method: 'Bank transfer', notify: '1' } });
  assert.match(msg(r), /Marked paid\. Ana got an email\./);
  assert.strictEqual(mails.length, 1);
  assert.strictEqual(mails[0].to, 'ana@lantern.games');
  assert.strictEqual(mails[0].replyTo, 'lead@moth.games');
  assert.match(mails[0].subject, /Moth Games paid your statement for Lantern, December 2025/);
  assert.match(mails[0].text, /€200\.00, on 2026-01-10 \(Bank transfer\)/);
  assert.ok(mails[0].text.includes('http://localhost' + link));
  r = await req('POST', G + '/payouts/2025-12/paid/' + ana.id, { cookie: me.cookie, form: { csrf: me.csrf, undo: '1', notify: '1' } });
  assert.match(msg(r), /Marked not paid/);
  r = await req('POST', G + '/payouts/2025-11/paid/' + ana.id, { cookie: me.cookie, form: { csrf: me.csrf, paid_at: '2025-12-05' } });
  assert.match(msg(r), /^.*Marked paid\.$/);
  assert.strictEqual(mails.length, 1);
  const page = await req('GET', link);
  assert.match(page.body, /<td class="b">2025<\/td><td>2<\/td><td>€300\.00<\/td><td>€100\.00<\/td><td>€200\.00<\/td>/);   // Nov paid, Dec not (undone)
});

test('a failed email still marks it paid and says so; no "Tell them" box for someone without an email', async () => {
  failMail = true;
  const r = await req('POST', G + '/payouts/2026-01/paid/' + ana.id, { cookie: me.cookie, form: { csrf: me.csrf, notify: '1' } });
  failMail = false;
  assert.match(msg(r), /err=Marked paid, but the email to Ana failed/);
  assert.ok(db.prepare("SELECT paid_at FROM statements WHERE member_id = ? AND month = '2026-01'").get(ana.id).paid_at);
  const month = await req('GET', G + '/payouts/2025-12', { cookie: me.cookie });
  assert.strictEqual((month.body.match(/name="notify"/g) || []).length, 1);   // Ana yes, Iva (no email) no
});

test('the yearly summary adds up, across currencies too', () => {
  const s = (month, total, cur, paid) => ({ month, paid_at: paid ? '2026-01-01' : null, detail: { total, currency: cur } });
  assert.deepStrictEqual(payouts.yearSummary([s('2026-02', 500, '€', true), s('2026-01', 700, '€'), s('2025-12', 100, '€', true), s('2026-01', 900, '$')]), [
    { year: '2026', currency: '$', count: 1, total: 900, paid: 0 },
    { year: '2026', currency: '€', count: 2, total: 1200, paid: 500 },
    { year: '2025', currency: '€', count: 1, total: 100, paid: 100 }
  ]);
});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  let failed = 0;
  for (const [n, fn] of tests) {
    try { await fn(); console.log('ok   ' + n); } catch (e) { failed++; console.log('FAIL ' + n + '\n     ' + (e.stack || e).toString().split('\n').slice(0, 4).join('\n     ')); }
  }
  server.close(); db.close();
  console.log('app collaborator tests: ' + (tests.length - failed) + ' of ' + tests.length + ' passed');
  process.exit(failed ? 1 : 0);
})();
