// Tests for the itch.io sync (app/lib/itch.js) against a fake itch.io API. Run: node tests/app_itch.test.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { open } = require('../app/lib/db');
const secretLib = require('../app/lib/secret');
const studios = require('../app/lib/studios');
const stores = require('../app/lib/stores');
const itch = require('../app/lib/itch');
const { syncTargets } = require('../app/cli');

const KEY = 'itchKEY0123456789abcdefghijklmnopqrstuvw';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-itch-'));
let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const noSleep = async () => {};

/*
 * A fake itch.io shaped like the documented GET /profile/games answer. Calls go through the real itch.fetchJson
 * (with a fake fetchImpl), so every sync also checks the header and the URL.
 */
function fakeItch(key = KEY) {
  const s = { games: [], calls: [], answers: [] };   // answers: queued { status, body } served before the games
  s.impl = async (url, init) => {
    s.calls.push({ url, init });
    assert.strictEqual(init.headers.Authorization, 'Bearer ' + key, 'the decrypted key is sent as a Bearer token');
    assert.ok(!url.includes(key), 'the key is never in the URL');
    assert.strictEqual(url, 'https://api.itch.io/profile/games');
    const a = s.answers.shift() || { status: 200, body: { games: s.games } };
    return { status: a.status, json: async () => JSON.parse(JSON.stringify(a.body)) };
  };
  s.fetch = (p, k) => itch.fetchJson(p, k, { fetchImpl: s.impl, sleep: noSleep });
  return s;
}
const game = (id, title, earnings, purchases) => ({ id, title, url: 'https://moth.itch.io/' + id, published: true,
  purchases_count: purchases, downloads_count: purchases * 3, views_count: 100,
  earnings: Object.entries(earnings).map(([currency, amount]) => ({ currency, amount, amount_formatted: String(amount) })) });

let n = 0;
function setup(name, email = 'lead@moth.example') {
  const file = path.join(tmp, name + '.key');
  if (!fs.existsSync(file)) secretLib.createSecretFile(file);
  const secret = secretLib.loadSecret(file);
  const dbFile = path.join(tmp, name + '.db');
  const db = open(dbFile);
  const id = studios.addStudio(db, 'Moth Games ' + (++n), email);
  stores.setKey(db, secret, id, 'itch', KEY);
  return { db, secret, id, dbFile };
}
const rows = (db, id) => db.prepare(`SELECT date, product_id, product_name, currency, gross_units, returned_units, net_units,
  gross4, returns4, tax4, net4 FROM store_sales WHERE studio_id = ? AND store = 'itch' ORDER BY date, product_id, currency`).all(id)
  .map((r) => Object.assign({}, r));

test('fetchJson: Bearer header, no key in the URL, retries 429/5xx and network errors, plain-words errors', async () => {
  const seen = [];
  const answers = [{ status: 429 }, { status: 503 }, { status: 200, body: { games: [] } }];
  const impl = async (url, init) => {
    seen.push([url, init.headers.Authorization]);
    const a = answers.shift();
    return { status: a.status, json: async () => { if (!a.body) throw new Error('not json'); return a.body; } };
  };
  const slept = [];
  assert.deepStrictEqual(await itch.fetchJson('/profile/games', KEY, { fetchImpl: impl, sleep: async (ms) => { slept.push(ms); } }), { games: [] });
  assert.strictEqual(seen.length, 3);
  seen.forEach(([url, auth]) => { assert.strictEqual(url, 'https://api.itch.io/profile/games'); assert.strictEqual(auth, 'Bearer ' + KEY); });
  assert.deepStrictEqual(slept, [2000, 4000]);

  const bad = (status, body) => async () => ({ status, json: async () => body });
  const noKey = (re) => (e) => re.test(e.message) && !e.message.includes(KEY);
  await assert.rejects(itch.fetchJson('/profile/games', KEY, { fetchImpl: bad(200, { errors: ['invalid key'] }) }), noKey(/didn't accept the key/));
  await assert.rejects(itch.fetchJson('/profile/games', KEY, { fetchImpl: bad(401, { errors: ['invalid key'] }) }), (e) => e.message === itch.BAD_KEY);
  await assert.rejects(itch.fetchJson('/profile/games', KEY, { fetchImpl: bad(403, null) }), (e) => e.message === itch.BAD_KEY);
  await assert.rejects(itch.fetchJson('/profile/games', KEY, { fetchImpl: bad(400, { errors: ['oops ' + KEY] }) }), noKey(/itch.io answered: oops/));
  await assert.rejects(itch.fetchJson('/profile/games', KEY, { fetchImpl: bad(500, null), sleep: noSleep }), /HTTP 500/);
  let tries = 0;
  const down = async () => { tries++; const e = new Error('connect failed for Bearer ' + KEY); e.code = 'ECONNREFUSED'; throw e; };
  await assert.rejects(itch.fetchJson('/profile/games', KEY, { fetchImpl: down, sleep: noSleep }), noKey(/Could not reach itch.io \(ECONNREFUSED\)/));
  assert.strictEqual(tries, 4, 'three retries after the first try');
  await assert.rejects(itch.fetchJson('/profile/games', 'has space', { fetchImpl: down }), /doesn't look like an itch.io API key/);
});

test('myGames and check read the documented answer', async () => {
  const s = fakeItch();
  s.games = [game(123, 'Moth Quest', { USD: 5047, EUR: 900 }, 12), { id: 9, title: 'Free Thing', purchases_count: 0, downloads_count: 40 }];
  assert.deepStrictEqual(await itch.myGames(s.fetch, KEY), [
    { id: '123', title: 'Moth Quest', earnings: { USD: 5047, EUR: 900 }, purchases: 12, downloads: 36 },
    { id: '9', title: 'Free Thing', earnings: {}, purchases: 0, downloads: 40 }
  ]);
  assert.deepStrictEqual(await itch.check(s.fetch, KEY), { games: 2 });
  s.answers.push({ status: 200, body: { errors: ['invalid key'] } });
  await assert.rejects(itch.check(s.fetch, KEY), /didn't accept the key/);
});

test('the first sync is the baseline (no sales rows); the next day gives the difference, exactly', async () => {
  const { db, secret, id } = setup('daily');
  const s = fakeItch();
  s.games = [game(123, 'Moth Quest', { USD: 5047 }, 10)];
  const r1 = await itch.syncItch(db, secret, id, { fetch: s.fetch, today: '2026-12-01' });
  assert.deepStrictEqual(r1, { status: 'ok', games: 1, rows: 0, baseline: true });
  assert.deepStrictEqual(rows(db, id), []);
  assert.deepStrictEqual(itch.baseline(db, id), { taken_on: '2026-12-01', earnings: { USD: 5047 }, purchases: 10 });
  const k = stores.keyInfo(db, id, 'itch');
  assert.ok(k.last_ok_at && !k.last_error && !k.running_since);

  s.games = [game(123, 'Moth Quest', { USD: 6046 }, 11)];   // one sale of $9.99
  const r2 = await itch.syncItch(db, secret, id, { fetch: s.fetch, today: '2026-12-02' });
  assert.deepStrictEqual(r2, { status: 'ok', games: 1, rows: 1, baseline: false });
  assert.deepStrictEqual(rows(db, id), [{ date: '2026-12-02', product_id: '123', product_name: 'Moth Quest', currency: 'USD',
    gross_units: 1, returned_units: 0, net_units: 1, gross4: 99900, returns4: 0, tax4: 0, net4: 99900 }]);
  assert.strictEqual(db.prepare("SELECT import_id FROM store_sales WHERE studio_id = ?").get(id).import_id, null);
  assert.deepStrictEqual(itch.baseline(db, id), { taken_on: '2026-12-01', earnings: { USD: 5047 }, purchases: 10 }, 'baseline stays the first day');

  s.games = [game(123, 'Moth Quest', { USD: 6046 }, 11)];   // nothing new
  assert.deepStrictEqual(await itch.syncItch(db, secret, id, { fetch: s.fetch, today: '2026-12-03' }), { status: 'ok', games: 1, rows: 0, baseline: false });
  assert.strictEqual(rows(db, id).length, 1);
});

test('re-running the first day stays a baseline; re-running a later day replaces its rows', async () => {
  const { db, secret, id } = setup('rerun');
  const s = fakeItch();
  s.games = [game(1, 'A', { USD: 1000 }, 1)];
  await itch.syncItch(db, secret, id, { fetch: s.fetch, today: '2026-12-01' });
  s.games = [game(1, 'A', { USD: 1500 }, 2)];
  assert.strictEqual((await itch.syncItch(db, secret, id, { fetch: s.fetch, today: '2026-12-01' })).baseline, true);
  assert.deepStrictEqual(rows(db, id), []);
  assert.deepStrictEqual(itch.baseline(db, id).earnings, { USD: 1500 });

  s.games = [game(1, 'A', { USD: 2000 }, 3)];
  await itch.syncItch(db, secret, id, { fetch: s.fetch, today: '2026-12-02' });
  s.games = [game(1, 'A', { USD: 2500 }, 4)];   // later the same day: one more sale
  await itch.syncItch(db, secret, id, { fetch: s.fetch, today: '2026-12-02' });
  await itch.syncItch(db, secret, id, { fetch: s.fetch, today: '2026-12-02' });
  assert.deepStrictEqual(rows(db, id).map((r) => [r.date, r.net4, r.net_units]), [['2026-12-02', 100000, 2]]);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM itch_snapshots WHERE studio_id = ?').get(id).n, 2);
});

test('refunds, a second currency, a game added later and a missed day', async () => {
  const { db, secret, id } = setup('mixed');
  const s = fakeItch();
  s.games = [game(1, 'Moth Quest', { USD: 10000 }, 10)];
  await itch.syncItch(db, secret, id, { fetch: s.fetch, today: '2026-12-01' });

  // Day 2: a $5 refund on Moth Quest, its first EUR sale, and a new game with sales already
  s.games = [game(1, 'Moth Quest', { USD: 9500, EUR: 799 }, 10), game(2, 'Lamp Sim', { USD: 300 }, 1)];
  assert.strictEqual((await itch.syncItch(db, secret, id, { fetch: s.fetch, today: '2026-12-02' })).rows, 3);
  assert.deepStrictEqual(rows(db, id).map((r) => [r.product_id, r.currency, r.gross4, r.returns4, r.net4, r.gross_units, r.returned_units, r.net_units]), [
    ['1', 'EUR', 79900, 0, 79900, 0, 0, 0],
    ['1', 'USD', 0, 50000, -50000, 0, 0, 0],
    ['2', 'USD', 30000, 0, 30000, 1, 0, 1]
  ]);

  // Day 3 is missed; day 4 sees both days' sales at once, on day 4. Units go on the USD row.
  s.games = [game(1, 'Moth Quest', { USD: 11500, EUR: 1598 }, 13), game(2, 'Lamp Sim', { USD: 300 }, 1)];
  await itch.syncItch(db, secret, id, { fetch: s.fetch, today: '2026-12-04' });
  assert.deepStrictEqual(rows(db, id).filter((r) => r.date === '2026-12-04').map((r) => [r.product_id, r.currency, r.net4, r.net_units]), [
    ['1', 'EUR', 79900, 0], ['1', 'USD', 200000, 3]
  ]);
  assert.ok(!rows(db, id).some((r) => r.date === '2026-12-03'));

  // A game only paid in EUR gets its units on the EUR row; fewer purchases count as returned units
  s.games = [game(1, 'Moth Quest', { USD: 11500, EUR: 1000 }, 12), game(2, 'Lamp Sim', { USD: 300 }, 1)];
  await itch.syncItch(db, secret, id, { fetch: s.fetch, today: '2026-12-05' });
  assert.deepStrictEqual(rows(db, id).filter((r) => r.date === '2026-12-05').map((r) => [r.currency, r.returns4, r.net4, r.returned_units, r.net_units]), [
    ['EUR', 59800, -59800, 1, -1]
  ]);
  const totals = db.prepare("SELECT currency, SUM(net4) AS net4 FROM store_sales WHERE studio_id = ? GROUP BY currency ORDER BY currency").all(id).map((r) => [r.currency, r.net4]);
  assert.deepStrictEqual(totals, [['EUR', 100000], ['USD', 180000]], 'sales add up to lifetime earnings less the baseline');
});

test('a currency missing from an answer counts as unchanged, not as a refund', async () => {
  const { db, secret, id } = setup('missing');
  const s = fakeItch();
  s.games = [game(1, 'A', { USD: 1000, EUR: 500 }, 2)];
  await itch.syncItch(db, secret, id, { fetch: s.fetch, today: '2026-12-01' });
  s.games = [game(1, 'A', { USD: 1200 }, 3)];
  await itch.syncItch(db, secret, id, { fetch: s.fetch, today: '2026-12-02' });
  assert.deepStrictEqual(rows(db, id).map((r) => [r.currency, r.net4]), [['USD', 20000]]);
});

test('a refused key is stored in plain words without the key, and running_since is cleared', async () => {
  const { db, secret, id } = setup('badkey');
  const s = fakeItch();
  s.answers.push({ status: 200, body: { errors: ['invalid key'] } });
  await assert.rejects(itch.syncItch(db, secret, id, { fetch: s.fetch, today: '2026-12-01' }), (e) => e.message === itch.BAD_KEY);
  const k = stores.keyInfo(db, id, 'itch');
  assert.strictEqual(k.last_error, itch.BAD_KEY);
  assert.strictEqual(k.running_since, null);
  assert.strictEqual(k.last_ok_at, null);
  const leak = async () => { throw new Error('boom Bearer ' + KEY); };
  await assert.rejects(itch.syncItch(db, secret, id, { fetch: leak, today: '2026-12-01' }), (e) => !e.message.includes(KEY));
  assert.ok(!stores.keyInfo(db, id, 'itch').last_error.includes(KEY));
  // A good sync clears the error
  s.games = [game(1, 'A', { USD: 1 }, 1)];
  await itch.syncItch(db, secret, id, { fetch: s.fetch, today: '2026-12-01' });
  assert.strictEqual(stores.keyInfo(db, id, 'itch').last_error, null);
});

test('429 then 200 is retried inside a sync', async () => {
  const { db, secret, id } = setup('retry');
  const s = fakeItch();
  s.answers.push({ status: 429, body: {} });
  s.games = [game(1, 'A', { USD: 100 }, 1)];
  assert.strictEqual((await itch.syncItch(db, secret, id, { fetch: s.fetch, today: '2026-12-01' })).games, 1);
  assert.strictEqual(s.calls.length, 2);
});

test('a sync already running is refused; one that crashed more than 2 hours ago is not', async () => {
  const { db, secret, id } = setup('busy');
  const s = fakeItch();
  const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString().replace(/\.\d{3}Z$/, 'Z');
  db.prepare("UPDATE store_keys SET running_since = ? WHERE studio_id = ?").run(iso(60 * 1000), id);
  await assert.rejects(itch.syncItch(db, secret, id, { fetch: s.fetch, today: '2026-12-01' }), /already running/);
  assert.strictEqual(s.calls.length, 0, 'itch.io is not asked');
  assert.ok(stores.keyInfo(db, id, 'itch').running_since, 'the running sync keeps its mark');
  db.prepare("UPDATE store_keys SET running_since = ? WHERE studio_id = ?").run(iso(3 * 3600 * 1000), id);
  assert.strictEqual((await itch.syncItch(db, secret, id, { fetch: s.fetch, today: '2026-12-01' })).status, 'ok');
  // Two at once: the second is refused while the first waits for itch.io
  let release;
  const slow = (p, k) => new Promise((r) => { release = () => r(s.fetch(p, k)); });
  const first = itch.syncItch(db, secret, id, { fetch: slow, today: '2026-12-02' });
  await assert.rejects(itch.syncItch(db, secret, id, { fetch: s.fetch, today: '2026-12-02' }), /already running/);
  release();
  assert.strictEqual((await first).status, 'ok');
  await assert.rejects(itch.syncItch(db, secret, id + 99, { fetch: s.fetch }), /no itch.io key/);
});

test('studios only see their own snapshots and rows', async () => {
  const { db, secret, id: a, dbFile } = setup('iso');
  const b = studios.addStudio(db, 'Lamp Studio', 'lamp@lamp.example');
  const KEY_B = 'lampKEY9876543210zyxwvutsrqponmlkjihgfed';
  stores.setKey(db, secret, b, 'itch', KEY_B);
  const sa = fakeItch(KEY), sb = fakeItch(KEY_B);
  sa.games = [game(1, 'Moth Quest', { USD: 1000 }, 1)];
  sb.games = [game(1, 'Lamp Sim', { USD: 50000 }, 9)];   // same itch game id in another account
  await itch.syncItch(db, secret, a, { fetch: sa.fetch, today: '2026-12-01' });
  await itch.syncItch(db, secret, b, { fetch: sb.fetch, today: '2026-12-01' });
  sa.games = [game(1, 'Moth Quest', { USD: 1500 }, 2)];
  sb.games = [game(1, 'Lamp Sim', { USD: 60000 }, 10)];
  await itch.syncItch(db, secret, a, { fetch: sa.fetch, today: '2026-12-02' });
  await itch.syncItch(db, secret, b, { fetch: sb.fetch, today: '2026-12-02' });
  assert.deepStrictEqual(rows(db, a).map((r) => [r.product_name, r.net4]), [['Moth Quest', 50000]]);
  assert.deepStrictEqual(rows(db, b).map((r) => [r.product_name, r.net4]), [['Lamp Sim', 1000000]]);
  assert.deepStrictEqual(itch.baseline(db, a).earnings, { USD: 1000 });
  assert.deepStrictEqual(itch.baseline(db, b).earnings, { USD: 50000 });
  assert.strictEqual(itch.baseline(db, b + 1), null);
  // Each key is bound to its studio
  assert.throws(() => secretLib.decrypt(secret, db.prepare("SELECT key_enc FROM store_keys WHERE studio_id = ?").get(a).key_enc, stores.context(b, 'itch')));
  // The key is encrypted at rest
  const blob = db.prepare("SELECT key_enc, key_hint FROM store_keys WHERE studio_id = ? AND store = 'itch'").get(a);
  assert.ok(!blob.key_enc.includes(KEY));
  assert.strictEqual(blob.key_hint, KEY.slice(-4));
  assert.strictEqual(stores.getKey(db, secret, a, 'itch'), KEY);
  db.close();
  for (const f of [dbFile, dbFile + '-wal']) if (fs.existsSync(f)) assert.ok(!fs.readFileSync(f).includes(Buffer.from(KEY)), 'no plain key in ' + path.basename(f));
});

test('syncAll goes on after one studio fails', async () => {
  const { db, secret, id: a } = setup('all');
  const b = studios.addStudio(db, 'Lamp Studio', 'lamp2@lamp.example');
  const c = studios.addStudio(db, 'No Itch', 'none@none.example');
  stores.setKey(db, secret, b, 'itch', 'lampKEY000000000000000000000000000000000');
  const s = fakeItch();
  s.games = [game(1, 'Moth Quest', { USD: 1000 }, 1)];
  const fetch = (p, k) => (k === KEY ? s.fetch(p, k) : Promise.reject(new Error(itch.BAD_KEY)));
  const logged = [];
  const out = await itch.syncAll(db, secret, { fetch, today: '2026-12-01', log: (m, id) => logged.push(id) });
  assert.deepStrictEqual(out, [
    { studio_id: a, status: 'ok', games: 1, rows: 0, baseline: true },
    { studio_id: b, status: 'failed', error: itch.BAD_KEY }
  ]);
  assert.deepStrictEqual(logged, [a]);
  assert.ok(!out.some((r) => r.studio_id === c));
  assert.strictEqual(stores.keyInfo(db, b, 'itch').last_error, itch.BAD_KEY);
});

test('gameRows: exact cents x 100, zero-money purchases keep their units', () => {
  const g = { id: '7', title: 'PWYW', earnings: { USD: 1000 }, purchases: 5 };
  assert.deepStrictEqual(itch.gameRows(g, { earnings: { USD: 1000 }, purchases: 3 }, '2026-12-02'), [{ date: '2026-12-02', product_id: '7',
    product_name: 'PWYW', currency: 'USD', gross_units: 2, returned_units: 0, net_units: 2, gross4: 0, returns4: 0, net4: 0 }]);
  assert.deepStrictEqual(itch.gameRows(g, { earnings: { USD: 1000 }, purchases: 5 }, '2026-12-02'), []);
  assert.strictEqual(itch.gameRows({ id: '8', title: 'X', earnings: { USD: 1 }, purchases: 1 }, null, 'd')[0].net4, 100);
  assert.deepStrictEqual(itch.earningsMap([{ currency: 'usd', amount: 5047 }, { currency: 'USD', amount: 3 }, { currency: '??', amount: 9 }]), { USD: 5050 });
});

test('cli: sync runs Steam for Steam-only studios, both stores where both keys exist; studios lists the itch.io key', () => {
  const { db, secret, id: both, dbFile } = setup('cli');
  studios.setKey(db, secret, both, 'ABCDEF0123456789ABCDEF0123456789');
  const steamOnly = studios.addStudio(db, 'Steam Only', 'steam@only.example');
  studios.setKey(db, secret, steamOnly, 'ABCDEF0123456789ABCDEF0123456780');
  const itchOnly = studios.addStudio(db, 'Itch Only', 'itch@only.example');
  stores.setKey(db, secret, itchOnly, 'itch', KEY);
  const none = studios.addStudio(db, 'Nothing', 'no@thing.example');
  assert.deepStrictEqual(syncTargets(db, '--all'), [
    { store: 'steam', id: both }, { store: 'steam', id: steamOnly }, { store: 'itch', id: both }, { store: 'itch', id: itchOnly }]);
  assert.deepStrictEqual(syncTargets(db, undefined), syncTargets(db, '--all'));
  assert.deepStrictEqual(syncTargets(db, String(steamOnly)), [{ store: 'steam', id: steamOnly }]);
  assert.deepStrictEqual(syncTargets(db, String(both)), [{ store: 'steam', id: both }, { store: 'itch', id: both }]);
  assert.deepStrictEqual(syncTargets(db, String(itchOnly)), [{ store: 'itch', id: itchOnly }]);
  assert.deepStrictEqual(syncTargets(db, String(none)), [{ store: 'steam', id: none }], 'no key: the usual Steam "no key yet" error');
  db.prepare("UPDATE store_keys SET last_error = 'itch.io didn''t accept the key.' WHERE studio_id = ?").run(itchOnly);
  db.close();
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'app', 'cli.js'), 'studios'],
    { env: Object.assign({}, process.env, { DIOBA_APP_DB: dbFile }), encoding: 'utf8' });
  const line = out.split('\n').find((l) => l.includes('Itch Only'));
  assert.ok(line.includes('itch.io key …' + KEY.slice(-4)) && line.includes('itch.io ERROR: itch.io didn\'t accept the key.'), line);
  assert.ok(!out.split('\n').find((l) => l.includes('Steam Only')).includes('itch.io'));
  assert.ok(!out.includes(KEY));
});

(async () => {
  for (const [name, fn] of tests) {
    try { await fn(); passed++; } catch (e) { console.error('FAIL: ' + name + '\n', e); process.exitCode = 1; }
  }
  console.log('app itch tests: ' + passed + ' of ' + tests.length + ' passed');
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* Windows keeps open database files locked */ }
})();
