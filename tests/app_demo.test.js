// Tests for the public demo (/studio/demo) and the first-run welcome step. Run: node tests/app_demo.test.js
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
const demo = require('../app/lib/demo');
const payouts = require('../app/lib/payouts');
const { createApp } = require('../app/server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-demo-'));
secretLib.createSecretFile(path.join(tmp, 'secret.key'));
const secret = secretLib.loadSecret(path.join(tmp, 'secret.key'));
const db = open(path.join(tmp, 'demo.db'));
const mails = [];
let steamCalls = 0;
const server = http.createServer(createApp({ db, secret, config: { baseUrl: 'http://localhost' }, mail: async (m) => { mails.push(m); },
  fetchJson: async () => { steamCalls++; return { response: { dates: [] } }; }, log: { error: () => {} } }));

let base;
function req(method, p, { form, cookie, ip } = {}) {
  return new Promise((resolve, reject) => {
    const data = form ? new URLSearchParams(form).toString() : null;
    const r = http.request(base + p, { method, headers: Object.assign({}, data != null ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(data) } : {},
      cookie ? { Cookie: cookie } : {}, ip ? { 'X-Real-IP': ip } : {}) }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    });
    r.on('error', reject); if (data != null) r.write(data); r.end();
  });
}
const msg = (r) => decodeURIComponent(String(r.headers.location || '')).replace(/\+/g, ' ');
const csrfOf = (h) => (h.match(/name="csrf" value="([^"]+)"/) || [])[1];
const demosCount = () => db.prepare('SELECT COUNT(*) AS n FROM studios WHERE demo_until IS NOT NULL').get().n;

const tests = [];
const test = (n, fn) => tests.push([n, fn]);
let d, dId;

test('opening /studio/demo only shows a button: links and crawlers never make demos', async () => {
  const r = await req('GET', '/studio/demo');
  assert.strictEqual(r.status, 200);
  assert.match(r.body, /<form method="post" action="\/studio\/demo"/);
  assert.match(r.body, /deleted after 24 hours/);
  assert.strictEqual(demosCount(), 0);
});

test('the button makes a filled-in demo studio of your own and logs you in', async () => {
  const r = await req('POST', '/studio/demo', { form: {}, ip: '10.1.1.1' });
  assert.strictEqual(r.status, 303);
  assert.match(r.headers.location, /^\/studio\/games\/\d+\/payouts\?ok=/);      // lands where Dioba shows its value
  assert.match(msg(r), /Open a month to see each person's statement/);
  d = r.headers['set-cookie'][0].split(';')[0];
  dId = db.prepare('SELECT id FROM studios WHERE demo_until IS NOT NULL').get().id;
  const st = db.prepare('SELECT * FROM studios WHERE id = ?').get(dId);
  assert.match(st.email, /^demo-[0-9a-f]{12}@demo\.invalid$/);
  assert.strictEqual(st.is_test, 1);
  assert.ok(Math.abs(Date.parse(st.demo_until) - Date.now() - 24 * 3600e3) < 60e3);
  const home = await req('GET', '/studio/', { cookie: d });
  assert.match(home.body, /Demo studio\./); assert.match(home.body, /Reserve a founding spot/);
  assert.match(home.body, /Moonlit Harbor/);
  assert.doesNotMatch(home.body, /demo\.invalid/);                 // the made-up address is never shown
  assert.doesNotMatch(home.body, /name="key"/);                    // no Steam key form in a demo
  assert.doesNotMatch(home.body, /Welcome to Dioba Sync/);       // demos skip the first-run step
  const people = db.prepare('SELECT email FROM team_members WHERE studio_id = ? ORDER BY id').all(dId).map((m) => m.email);
  assert.deepStrictEqual(people, ['ana@example.com', 'ben@example.com', 'cleo@example.com']);
  // Sample Steam sales for the Finances page, in the same six months as the typed revenue
  const salesMonths = db.prepare('SELECT DISTINCT substr(date, 1, 7) AS m FROM sales WHERE studio_id = ? ORDER BY m').all(dId).map((r) => r.m);
  const typedMonths = db.prepare('SELECT month FROM revenue_months WHERE studio_id = ? ORDER BY month').all(dId).map((r) => r.month);
  assert.deepStrictEqual(salesMonths, typedMonths);
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM steam_discounts WHERE studio_id = ?').get(dId).n > 0);
});

test('sending statements in a demo emails no one, but they count as sent and the private link works', async () => {
  const home = await req('GET', '/studio/', { cookie: d });
  const csrf = csrfOf(home.body);
  const game = db.prepare('SELECT * FROM games WHERE studio_id = ?').get(dId);
  const month = db.prepare('SELECT month FROM revenue_months WHERE game_id = ? ORDER BY month DESC').get(game.id).month;
  const r = await req('POST', '/studio/games/' + game.id + '/payouts/' + month + '/send', { cookie: d, form: { csrf, confirm: '1' } });
  assert.match(msg(r), /Sent to/); assert.match(msg(r), /Demo: nothing was emailed/);
  assert.strictEqual(mails.length, 0);
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM statements WHERE studio_id = ?').get(dId).n > 0);
  const team = await req('GET', '/studio/games/' + game.id + '/team', { cookie: d });
  const link = (team.body.match(/http:\/\/localhost(\/studio\/s\/[A-Za-z0-9_-]+)/) || [])[1];
  assert.ok(link, 'a private link is shown');
  const page = await req('GET', link);
  assert.strictEqual(page.status, 200);
  assert.doesNotMatch(page.body, /demo\.invalid/);                 // no made-up contact address for collaborators either
  const paid = await req('POST', '/studio/games/' + game.id + '/payouts/' + month + '/paid/' + db.prepare('SELECT id FROM team_members WHERE studio_id = ? AND name = ?').get(dId, 'Ana').id,
    { cookie: d, form: { csrf, notify: '1' } });
  assert.match(msg(paid), /Demo: Ana would get an email now/);
  assert.strictEqual(mails.length, 0);
});

test('a demo can\'t connect Steam or get login emails', async () => {
  const csrf = csrfOf((await req('GET', '/studio/', { cookie: d })).body);
  let r = await req('POST', '/studio/steam/key', { cookie: d, form: { csrf, key: 'A'.repeat(32) } });
  assert.match(msg(r), /demo can't connect to Steam/);
  r = await req('POST', '/studio/sync', { cookie: d, form: { csrf } });
  assert.match(msg(r), /demo can't connect to Steam/);
  assert.strictEqual(steamCalls, 0);
  const email = db.prepare('SELECT email FROM studios WHERE id = ?').get(dId).email;
  r = await req('POST', '/studio/login', { form: { email }, ip: '10.1.1.2' });
  assert.strictEqual(r.headers.location, '/studio/login/sent');   // the same answer as always
  assert.strictEqual(mails.length, 0);
});

test('demos are limited per address, and expired demos are deleted with everything in them', async () => {
  for (let i = 0; i < 4; i++) await req('POST', '/studio/demo', { form: {}, ip: '10.9.9.9' });
  const blocked = await req('POST', '/studio/demo', { form: {}, ip: '10.9.9.9' });
  assert.strictEqual(blocked.status, 303);   // the fifth is still allowed (5 an hour)
  const sixth = await req('POST', '/studio/demo', { form: {}, ip: '10.9.9.9' });
  assert.strictEqual(sixth.status, 429);
  const before = demosCount();
  assert.strictEqual(demo.cleanup(db, Date.now() + 25 * 3600e3), before);
  assert.strictEqual(demosCount(), 0);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM team_members WHERE studio_id = ?').get(dId).n, 0);
  assert.strictEqual((await req('GET', '/studio/', { cookie: d })).status, 303);   // the old demo session is gone too
});

test('a new real studio first names its game and picks a currency; "Delete everything" is folded away', async () => {
  const id = studios.addStudio(db, 'Fern Games', 'hi@fern.games');
  const s = auth.consumeLogin(db, auth.linkFor(db, id));
  const c = 'dioba_session=' + s.cookie;
  const home = await req('GET', '/studio/', { cookie: c });
  assert.match(home.body, /Welcome to Dioba Sync/);
  assert.doesNotMatch(home.body, /Delete everything/);                                             // it lives in Settings now
  assert.match((await req('GET', '/studio/settings', { cookie: c })).body, /<details class="panel danger"[^>]*><summary>Delete everything<\/summary>/);
  const r = await req('POST', '/studio/welcome', { cookie: c, form: { csrf: csrfOf(home.body), name: '  Lantern Keeper ', currency: '$' } });
  const game = db.prepare('SELECT * FROM games WHERE studio_id = ?').get(id);
  assert.strictEqual(game.name, 'Lantern Keeper');
  assert.strictEqual(r.headers.location.split('?')[0], '/studio/games/' + game.id);
  assert.match(msg(r), /Next: add Lantern Keeper's revenue/);
  assert.strictEqual(db.prepare('SELECT currency FROM studio_settings WHERE studio_id = ?').get(id).currency, '$');
  const again = await req('GET', '/studio/', { cookie: c });
  assert.doesNotMatch(again.body, /Welcome to Dioba Sync/);      // shown once
  assert.match(again.body, /Getting started/);
});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  let failed = 0;
  for (const [n, fn] of tests) {
    try { await fn(); console.log('ok   ' + n); } catch (e) { failed++; console.log('FAIL ' + n + '\n     ' + (e.stack || e).toString().split('\n').slice(0, 4).join('\n     ')); }
  }
  server.close(); db.close();
  console.log('app demo tests: ' + (tests.length - failed) + ' of ' + tests.length + ' passed');
  process.exit(failed ? 1 : 0);
})();
