// Tests for the account tools that dioba.app/admin uses (/internal/ on the web app), on a real local server.
// Run: node tests/app_admin.test.js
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
const admin = require('../app/lib/admin');
const revenue = require('../app/lib/revenue');
const payouts = require('../app/lib/payouts');
const { createApp } = require('../app/server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-admin-'));
secretLib.createSecretFile(path.join(tmp, 'secret.key'));
const secret = secretLib.loadSecret(path.join(tmp, 'secret.key'));
const db = open(path.join(tmp, 'admin.db'));
const otherId = studios.addStudio(db, 'Moth Games', 'lead@moth.games');
const TOKEN = 'b'.repeat(64);

const mails = [];
let failMail = false;
const app = createApp({ db, secret, config: { baseUrl: 'http://localhost', bridgeToken: TOKEN }, mail: async (m) => { if (failMail) throw new Error('down'); mails.push(m); }, log: { error: () => {} } });
const server = http.createServer(app);

let base;
function call(method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const h = Object.assign({ 'X-Dioba-Bridge': TOKEN }, data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}, headers);
    const r = http.request(base + p, { method, headers: h }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(b); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, body: b, json }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
function form(p, fields, cookie) {
  return new Promise((resolve, reject) => {
    const data = new URLSearchParams(fields).toString();
    const r = http.request(base + p, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(data) }, cookie ? { Cookie: cookie } : {}) }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    });
    r.on('error', reject); r.write(data); r.end();
  });
}
function get(p, cookie) {
  return new Promise((resolve, reject) => {
    http.get(base + p, { headers: cookie ? { Cookie: cookie } : {} }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    }).on('error', reject);
  });
}

const tests = [];
const test = (n, fn) => tests.push([n, fn]);

test('without the token, or through nginx, /internal/ does not exist', async () => {
  for (const h of [{ 'X-Dioba-Bridge': '' }, { 'X-Dioba-Bridge': 'c'.repeat(64) }, { 'X-Dioba-Bridge': 'short' }, { 'X-Real-IP': '1.2.3.4' }, { 'X-Forwarded-For': '1.2.3.4' }]) {
    const r = await call('GET', '/internal/accounts', null, h);
    assert.strictEqual(r.status, 404, JSON.stringify(h));
  }
  const r = await call('POST', '/internal/accounts', { name: 'Sneaky', test: true }, { 'X-Dioba-Bridge': 'nope' });
  assert.strictEqual(r.status, 404);
  assert.ok(!db.prepare("SELECT 1 FROM studios WHERE name = 'Sneaky'").get());
  // A server with no token set up refuses everything, even an empty token
  const off = http.createServer(createApp({ db, secret, config: { baseUrl: 'http://localhost', bridgeTokenFile: path.join(tmp, 'missing') }, mail: async () => {}, log: { error: () => {} } }));
  await new Promise((res) => off.listen(0, '127.0.0.1', res));
  const offRes = await new Promise((res) => http.get('http://127.0.0.1:' + off.address().port + '/internal/accounts', { headers: { 'X-Dioba-Bridge': '' } }, (x) => { x.resume(); res(x.statusCode); }));
  off.close();
  assert.strictEqual(offRes, 404);
});

test('the studio admin page is gone', async () => {
  assert.strictEqual((await get('/studio/admin')).status, 404);
  assert.ok(!db.prepare('PRAGMA table_info(studios)').all().some((c) => c.name === 'is_admin'));
});

test('a test account without an email gets a made-up one, and sample data that adds up', async () => {
  const r = await call('POST', '/internal/accounts', { name: 'Test <Studio>', test: true, sample: true, invite: true, sample_email: 'Me@Dioba.dev' });
  assert.strictEqual(r.status, 200);
  assert.match(r.json.message, /as a test account/); assert.match(r.json.message, /Sample data added/); assert.match(r.json.message, /No invite sent/);
  assert.strictEqual(mails.length, 0);
  const a = admin.get(db, r.json.id);
  assert.match(a.email, /^test-\d+-[a-z0-9]+@example\.com$/);
  assert.strictEqual(a.is_test, 1);
  const game = db.prepare('SELECT * FROM games WHERE studio_id = ?').get(a.id);
  assert.strictEqual(game.name, 'Sample game'); assert.strictEqual(game.advance_cents, 800000);
  const rows = revenue.rows(db, game);
  assert.strictEqual(rows.length, 6);
  assert.strictEqual(rows[rows.length - 1].month, admin.lastMonths(1)[0]);
  const people = db.prepare('SELECT * FROM team_members WHERE game_id = ? ORDER BY id').all(game.id);
  assert.deepStrictEqual(people.map((m) => m.email), ['me@dioba.dev', 'me@dioba.dev', 'me@dioba.dev']);
  const calc = payouts.calc(db, game);
  assert.strictEqual(calc.result.months.length, 6);
  assert.ok(calc.result.months.some((m) => m.payouts.some((x) => x.total > 0)));
  const list = await call('GET', '/internal/accounts');
  const row = list.json.accounts.find((x) => x.id === a.id);
  assert.strictEqual(row.name, 'Test <Studio>'); assert.strictEqual(row.can_mail, false); assert.strictEqual(row.games, 1); assert.strictEqual(row.people, 3);
  assert.strictEqual(list.json.accounts.find((x) => x.id === otherId).can_mail, true);
});

test('sample people without an email given have none, so nothing can be sent by mistake', async () => {
  const r = await call('POST', '/internal/accounts', { name: 'Quiet test', test: true, sample: true });
  const game = db.prepare('SELECT * FROM games WHERE studio_id = ?').get(r.json.id);
  assert.deepStrictEqual(db.prepare('SELECT email FROM team_members WHERE game_id = ?').all(game.id).map((m) => m.email), ['', '', '']);
});

test('a real account gets an invite whose link works for days, not minutes', async () => {
  const r = await call('POST', '/internal/accounts', { name: 'Fern Games', email: ' Hello@Fern.games ', invite: true });
  assert.match(r.json.message, /Invite emailed/);
  assert.strictEqual(mails.length, 1);
  assert.strictEqual(mails[0].to, 'hello@fern.games');
  assert.match(mails[0].subject, /beta account/);
  assert.match(mails[0].html, /Fern Games/); assert.match(mails[0].text, /3 days/);
  const token = mails[0].text.match(/token=([A-Za-z0-9_-]+)/)[1];
  const row = db.prepare('SELECT expires_at FROM login_tokens ORDER BY rowid DESC LIMIT 1').get();
  assert.ok(Date.parse(row.expires_at) - Date.now() > 71 * 3600e3);
  assert.strictEqual((await form('/studio/auth', { token })).status, 303);
  const dup = await call('POST', '/internal/accounts', { name: 'Again', email: 'hello@fern.games' });
  assert.strictEqual(dup.status, 400); assert.match(dup.json.error, /There is already an account for hello@fern.games/);
  const bad = await call('POST', '/internal/accounts', { name: 'No mail' });
  assert.strictEqual(bad.status, 400); assert.match(bad.json.error, /email address looks wrong/);
  failMail = true;
  const fail = await call('POST', '/internal/accounts/' + otherId + '/invite', {});
  failMail = false;
  assert.strictEqual(fail.status, 400); assert.match(fail.json.error, /The invite email failed/);
});

test('a login link opens a test account; nothing is emailed to made-up addresses', async () => {
  const a = db.prepare("SELECT * FROM studios WHERE name = 'Test <Studio>'").get();
  const r = await call('POST', '/internal/accounts/' + a.id + '/link', {});
  assert.strictEqual(r.json.minutes, 60); assert.strictEqual(r.json.name, 'Test <Studio>');
  const token = r.json.link.match(/token=([A-Za-z0-9_-]+)/)[1];
  const ok = await form('/studio/auth', { token });
  const c = ok.headers['set-cookie'][0].split(';')[0];
  const home = await get('/studio/', c);
  assert.match(home.body, /Test &lt;Studio&gt;/);
  assert.match(home.body, /Test account/);
  assert.doesNotMatch(home.body, /Admin</);
  const inv = await call('POST', '/internal/accounts/' + a.id + '/invite', {});
  assert.match(inv.json.error, /can't receive email/);
});

test('deleting: real accounts need their email typed; test accounts all at once', async () => {
  let r = await call('POST', '/internal/accounts/' + otherId + '/delete', { confirm: 'yes' });
  assert.match(r.json.error, /Type the account's email/);
  assert.ok(admin.get(db, otherId));
  r = await call('POST', '/internal/accounts/' + otherId + '/delete', { confirm: 'LEAD@moth.games' });
  assert.match(r.json.message, /Deleted Moth Games/);
  assert.strictEqual(admin.get(db, otherId), null);
  r = await call('POST', '/internal/accounts/999/delete', {});
  assert.match(r.json.error, /That account doesn't exist/);
  r = await call('POST', '/internal/tests/delete', {});
  assert.match(r.json.message, /Deleted 2 test accounts/);
  assert.deepStrictEqual(db.prepare('SELECT name FROM studios ORDER BY id').all().map((x) => x.name), ['Fern Games']);
  const what = (await call('GET', '/internal/accounts')).json.events.map((e) => e.what).join('\n');
  for (const t of ['Added test account Test <Studio>', 'Invite emailed to hello@fern.games', 'Made a login link', 'Deleted account Moth Games', 'Deleted 2 test account(s)']) assert.ok(what.includes(t), t);
});

test('an older database gets the test column', () => {
  const file = path.join(tmp, 'old.db');
  const old = new DatabaseSync(file);
  old.exec('CREATE TABLE studios (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL)');
  old.exec("INSERT INTO studios VALUES (1, 'Old', 'old@x.example', '2026-01-01T00:00:00Z')");
  old.close();
  const d = open(file);
  assert.deepStrictEqual({ ...d.prepare('SELECT is_test FROM studios').get() }, { is_test: 0 });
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
