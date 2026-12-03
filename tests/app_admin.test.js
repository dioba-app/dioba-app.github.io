// Tests for the admin page (/studio/admin) on a real local server. Run: node tests/app_admin.test.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { open } = require('../app/lib/db');
const secretLib = require('../app/lib/secret');
const studios = require('../app/lib/studios');
const auth = require('../app/lib/auth');
const admin = require('../app/lib/admin');
const revenue = require('../app/lib/revenue');
const payouts = require('../app/lib/payouts');
const { createApp } = require('../app/server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-admin-'));
secretLib.createSecretFile(path.join(tmp, 'secret.key'));
const secret = secretLib.loadSecret(path.join(tmp, 'secret.key'));
const db = open(path.join(tmp, 'admin.db'));
const bossId = studios.addStudio(db, 'Dioba', 'boss@dioba.dev');
const otherId = studios.addStudio(db, 'Moth Games', 'lead@moth.games');

const mails = [];
let failMail = false;
const app = createApp({ db, secret, config: { baseUrl: 'http://localhost' }, mail: async (m) => { if (failMail) throw new Error('down'); mails.push(m); }, log: { error: () => {} } });
const server = http.createServer(app);

let base;
function req(method, p, { form, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const data = form ? new URLSearchParams(form).toString() : null;
    const r = http.request(base + p, { method, headers: Object.assign({}, data ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(data) } : {}, cookie ? { Cookie: cookie } : {}) }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
const csrfOf = (h) => (h.match(/name="csrf" value="([^"]+)"/) || [])[1];
const decode = (s) => decodeURIComponent(String(s || '').replace(/\+/g, ' '));
async function loginAs(studioId) {
  const t = auth.linkFor(db, studioId, 15);
  const r = await req('POST', '/studio/auth', { form: { token: t } });
  return r.headers['set-cookie'][0].split(';')[0];
}

const tests = [];
const test = (n, fn) => tests.push([n, fn]);
let boss, csrf;

test('the admin page is hidden from studios that are not admins', async () => {
  const c = await loginAs(otherId);
  let r = await req('GET', '/studio/admin', { cookie: c });
  assert.strictEqual(r.status, 404);
  const home = await req('GET', '/studio/', { cookie: c });
  assert.doesNotMatch(home.body, /href="\/studio\/admin"/);
  r = await req('POST', '/studio/admin/accounts', { cookie: c, form: { csrf: csrfOf(home.body), name: 'Sneaky', email: 'x@y.example' } });
  assert.strictEqual(r.status, 404);
  assert.ok(!db.prepare("SELECT 1 FROM studios WHERE name = 'Sneaky'").get());
  r = await req('GET', '/studio/admin');
  assert.strictEqual(r.status, 404);       // logged out: no hint that the page exists
});

test('make-admin opens the page, linked from the header', async () => {
  assert.strictEqual(admin.setAdmin(db, 'BOSS@dioba.dev'), 1);
  assert.strictEqual(admin.setAdmin(db, 'nobody@dioba.dev'), 0);
  boss = await loginAs(bossId);
  const home = await req('GET', '/studio/', { cookie: boss });
  assert.match(home.body, /href="\/studio\/admin"/);
  const r = await req('GET', '/studio/admin', { cookie: boss });
  assert.strictEqual(r.status, 200);
  assert.match(r.body, /Accounts \(2\)/);
  assert.match(r.body, /lead@moth.games/);
  csrf = csrfOf(r.body);
  const bad = await req('POST', '/studio/admin/accounts', { cookie: boss, form: { csrf: 'nope', name: 'X', test: '1' } });
  assert.strictEqual(bad.status, 403);
});

test('a test account without an email gets a made-up one, and sample data that adds up', async () => {
  const r = await req('POST', '/studio/admin/accounts', { cookie: boss, form: { csrf, name: 'Test <Studio>', test: '1', sample: '1', invite: '1' } });
  assert.strictEqual(r.status, 303);
  const msg = decode(r.headers.location.split('ok=')[1]);
  assert.match(msg, /as a test account/); assert.match(msg, /Sample data added/); assert.match(msg, /No invite sent/);
  assert.strictEqual(mails.length, 0);
  const a = db.prepare("SELECT * FROM studios WHERE name = 'Test <Studio>'").get();
  assert.match(a.email, /^test-\d+-[a-z0-9]+@example\.com$/);
  assert.strictEqual(a.is_test, 1); assert.strictEqual(a.is_admin, 0);
  const game = db.prepare('SELECT * FROM games WHERE studio_id = ?').get(a.id);
  assert.strictEqual(game.name, 'Sample game'); assert.strictEqual(game.advance_cents, 800000);
  const rows = revenue.rows(db, game);
  assert.strictEqual(rows.length, 6);
  assert.strictEqual(rows[rows.length - 1].month, admin.lastMonths(1)[0]);
  const people = db.prepare('SELECT * FROM team_members WHERE game_id = ? ORDER BY id').all(game.id);
  assert.deepStrictEqual(people.map((m) => m.email), ['boss@dioba.dev', 'boss@dioba.dev', 'boss@dioba.dev']);
  const calc = payouts.calc(db, game);
  assert.strictEqual(calc.result.months.length, 6);
  assert.ok(calc.result.months.some((m) => m.payouts.some((x) => x.total > 0)));
  const page = await req('GET', '/studio/admin', { cookie: boss });
  assert.match(page.body, /Test &lt;Studio&gt;/);
  assert.match(page.body, /Delete the test account/);
});

test('a real account gets an invite whose link works for days, not minutes', async () => {
  const r = await req('POST', '/studio/admin/accounts', { cookie: boss, form: { csrf, name: 'Fern Games', email: ' Hello@Fern.games ', invite: '1' } });
  assert.match(decode(r.headers.location), /Invite emailed/);
  assert.strictEqual(mails.length, 1);
  assert.strictEqual(mails[0].to, 'hello@fern.games');
  assert.strictEqual(mails[0].replyTo, 'boss@dioba.dev');
  assert.match(mails[0].subject, /beta account/);
  assert.match(mails[0].html, /Fern Games/); assert.match(mails[0].text, /3 days/);
  const token = mails[0].text.match(/token=([A-Za-z0-9_-]+)/)[1];
  const row = db.prepare('SELECT expires_at FROM login_tokens ORDER BY rowid DESC LIMIT 1').get();
  assert.ok(Date.parse(row.expires_at) - Date.now() > 71 * 3600e3);
  const ok = await req('POST', '/studio/auth', { form: { token } });
  assert.strictEqual(ok.status, 303);
  const dup = await req('POST', '/studio/admin/accounts', { cookie: boss, form: { csrf, name: 'Again', email: 'hello@fern.games' } });
  assert.match(decode(dup.headers.location), /err=There is already an account for hello@fern.games/);
  const bad = await req('POST', '/studio/admin/accounts', { cookie: boss, form: { csrf, name: 'No mail' } });
  assert.match(decode(bad.headers.location), /email address looks wrong/);
  failMail = true;
  const fail = await req('POST', '/studio/admin/accounts/' + otherId + '/invite', { cookie: boss, form: { csrf } });
  failMail = false;
  assert.match(decode(fail.headers.location), /err=The invite email failed/);
});

test('a login link opens a test account; nothing is emailed to made-up addresses', async () => {
  const a = db.prepare("SELECT * FROM studios WHERE name = 'Test <Studio>'").get();
  const r = await req('POST', '/studio/admin/accounts/' + a.id + '/link', { cookie: boss, form: { csrf } });
  assert.strictEqual(r.status, 200);
  assert.match(r.body, /private window/);
  const token = r.body.match(/token=([A-Za-z0-9_-]+)/)[1];
  const ok = await req('POST', '/studio/auth', { form: { token } });
  const c = ok.headers['set-cookie'][0].split(';')[0];
  const home = await req('GET', '/studio/', { cookie: c });
  assert.match(home.body, /Test &lt;Studio&gt;/);
  const inv = await req('POST', '/studio/admin/accounts/' + a.id + '/invite', { cookie: boss, form: { csrf } });
  assert.match(decode(inv.headers.location), /err=.*can't receive email/);
  const self = await req('POST', '/studio/admin/accounts/' + bossId + '/link', { cookie: boss, form: { csrf } });
  assert.match(decode(self.headers.location), /err=That's your own account/);
});

test('deleting: real accounts need their email typed, never your own, and test accounts all at once', async () => {
  let r = await req('POST', '/studio/admin/accounts/' + otherId + '/delete', { cookie: boss, form: { csrf, confirm: 'yes' } });
  assert.match(decode(r.headers.location), /err=Type the account's email/);
  assert.ok(admin.get(db, otherId));
  r = await req('POST', '/studio/admin/accounts/' + otherId + '/delete', { cookie: boss, form: { csrf, confirm: 'LEAD@moth.games' } });
  assert.match(decode(r.headers.location), /ok=Deleted Moth Games/);
  assert.strictEqual(admin.get(db, otherId), null);
  r = await req('POST', '/studio/admin/accounts/' + bossId + '/delete', { cookie: boss, form: { csrf, confirm: 'boss@dioba.dev' } });
  assert.match(decode(r.headers.location), /err=You can't delete your own account/);
  r = await req('POST', '/studio/admin/accounts/999/delete', { cookie: boss, form: { csrf } });
  assert.match(decode(r.headers.location), /err=That account doesn't exist/);
  await req('POST', '/studio/admin/accounts', { cookie: boss, form: { csrf, name: 'Second test', test: '1' } });
  r = await req('POST', '/studio/admin/tests/delete', { cookie: boss, form: { csrf, confirm: 'delete' } });
  assert.match(decode(r.headers.location), /err=/);
  r = await req('POST', '/studio/admin/tests/delete', { cookie: boss, form: { csrf, confirm: 'DELETE' } });
  assert.match(decode(r.headers.location), /ok=Deleted 2 test accounts/);
  assert.deepStrictEqual(db.prepare('SELECT name FROM studios ORDER BY id').all().map((x) => x.name), ['Dioba', 'Fern Games']);
  const page = await req('GET', '/studio/admin', { cookie: boss });
  for (const t of ['Added test account Test &lt;Studio&gt;', 'Invite emailed to hello@fern.games', 'Made a login link', 'Deleted account Moth Games', 'Deleted 2 test account(s)']) assert.ok(page.body.includes(t), t);
});

test('an older database gets the admin columns', () => {
  const file = path.join(tmp, 'old.db');
  const old = new DatabaseSync(file);
  old.exec('CREATE TABLE studios (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL)');
  old.exec("INSERT INTO studios VALUES (1, 'Old', 'old@x.example', '2026-01-01T00:00:00Z')");
  old.close();
  const d = open(file);
  assert.deepStrictEqual({ ...d.prepare('SELECT is_admin, is_test FROM studios').get() }, { is_admin: 0, is_test: 0 });
  d.close();
});

test('the sample months are the six months before this one, across New Year', () => {
  assert.deepStrictEqual(admin.lastMonths(3, new Date(Date.UTC(2027, 0, 15))), ['2026-10', '2026-11', '2026-12']);
  assert.deepStrictEqual(admin.lastMonths(2, new Date(Date.UTC(2026, 11, 3))), ['2026-10', '2026-11']);
  assert.ok(admin.noMail('a@example.com') && admin.noMail('a@studio.test') && !admin.noMail('a@moth.games'));
});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  let failed = 0;
  for (const [n, fn] of tests) {
    try { await fn(); console.log('ok   ' + n); } catch (e) { failed++; console.log('FAIL ' + n + '\n     ' + (e.stack || e).toString().split('\n').slice(0, 4).join('\n     ')); }
  }
  server.close(); db.close();
  console.log('app admin tests: ' + (tests.length - failed) + ' of ' + tests.length + ' passed');
  process.exit(failed ? 1 : 0);
})();
