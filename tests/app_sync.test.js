// Tests for the Dioba Sync prototype (app/) against a fake Steam API. Run: node tests/app_sync.test.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { open } = require('../app/lib/db');
const secretLib = require('../app/lib/secret');
const studios = require('../app/lib/studios');
const steam = require('../app/lib/steam');
const { syncStudio, monthlyReport } = require('../app/lib/sync');

const KEY = 'ABCDEF0123456789ABCDEF0123456789';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-app-'));
let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

/* A fake Steam partner API shaped like the documented responses: two records per page, ids increase. */
function fakeSteam() {
  const s = { days: {}, changes: [], calls: [], failOn: null };
  s.fetchJson = async (url) => {
    s.calls.push(url);
    if (s.failOn && url.includes(s.failOn)) throw new Error('Steam answered HTTP 503.');
    const q = Object.fromEntries(new URL(url).searchParams);
    assert.strictEqual(q.key, KEY, 'the decrypted key is sent to Steam');
    if (url.includes('GetChangedDatesForPartner')) {
      const c = s.changes.find((x) => x.from === q.highwatermark) || { dates: [], next: q.highwatermark };
      return { response: { dates: c.dates, result_highwatermark: c.next } };
    }
    const after = Number(q.highwatermark_id);
    const page = (s.days[q.date] || []).filter((r) => r.id > after).slice(0, 2);
    return { response: {
      results: page.map((r) => r.rec),
      app_info: [{ appid: 480, app_name: 'Space Game' }],
      package_info: [{ packageid: 1001, package_name: 'Space Game Standard' }],
      max_id: page.length ? String(page[page.length - 1].id) : q.highwatermark_id
    } };
  };
  return s;
}
const rec = (net, extra) => Object.assign({ line_item_type: 'Package', packageid: 1001, primary_appid: 480, package_sale_type: 'Steam',
  country_code: 'DE', platform: 'Windows', currency: 'EUR', net_units_sold: 1, gross_sales_usd: '0', gross_returns_usd: '0',
  net_tax_usd: '0', net_sales_usd: net }, extra || {});

function setup(name) {
  const file = path.join(tmp, name + '.key');
  secretLib.createSecretFile(file);
  const secret = secretLib.loadSecret(file);
  const db = open(path.join(tmp, name + '.db'));
  const id = studios.addStudio(db, 'Moth Games', 'Lead@Moth.example');
  studios.setKey(db, secret, id, KEY);
  return { db, secret, id, dbFile: path.join(tmp, name + '.db') };
}

test('first sync downloads every changed date, following paging, and saves the highwatermark', async () => {
  const { db, secret, id } = setup('first');
  const s = fakeSteam();
  s.days['2026/07/15'] = [1, 2, 3, 4, 5].map((i) => ({ id: i * 10, rec: rec('100.1250') }));
  s.days['2026/08/03'] = [{ id: 1, rec: rec('4000.0000') }, { id: 2, rec: rec('1000.0000', { line_item_type: 'MicroTxn', packageid: 0, appid: 480, primary_appid: 0 }) }];
  s.changes.push({ from: '0', dates: ['2026/07/15', '2026/08/03'], next: '42' });
  const r = await syncStudio(db, secret, id, { fetchJson: s.fetchJson });
  assert.deepStrictEqual(r, { status: 'ok', dates: 2, rows: 7, left: 0 });
  const julyPages = s.calls.filter((u) => u.includes('2026%2F07%2F15')).map((u) => new URL(u).searchParams.get('highwatermark_id'));
  assert.deepStrictEqual(julyPages, ['0', '20', '40', '50']);
  assert.strictEqual(db.prepare('SELECT highwatermark FROM sync_state WHERE studio_id = ?').get(id).highwatermark, '42');
  const rep = monthlyReport(db, id);
  assert.deepStrictEqual(rep.map((x) => [x.month, x.game, x.net_usd]), [['2026-07', 'Space Game', 500.625], ['2026-08', 'Space Game', 5000]]);
});

test('a restated date replaces its rows; nothing new leaves everything as it is', async () => {
  const { db, secret, id } = setup('restate');
  const s = fakeSteam();
  s.days['2026/08/03'] = [{ id: 1, rec: rec('10.0000') }, { id: 2, rec: rec('20.0000') }, { id: 3, rec: rec('30.0000') }];
  s.changes.push({ from: '0', dates: ['2026/08/03'], next: '100' });
  await syncStudio(db, secret, id, { fetchJson: s.fetchJson });
  s.days['2026/08/03'] = [{ id: 1, rec: rec('10.0000') }, { id: 2, rec: rec('15.0000') }];   // a refund settled late
  s.changes.push({ from: '100', dates: ['2026/08/03'], next: '200' });
  await syncStudio(db, secret, id, { fetchJson: s.fetchJson });
  assert.strictEqual(monthlyReport(db, id)[0].net_usd, 25);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM sales WHERE studio_id = ?').get(id).n, 2);
  const r = await syncStudio(db, secret, id, { fetchJson: s.fetchJson });
  assert.deepStrictEqual(r, { status: 'ok', dates: 0, rows: 0, left: 0 });
  assert.strictEqual(db.prepare('SELECT highwatermark FROM sync_state WHERE studio_id = ?').get(id).highwatermark, '200');
});

test('an interrupted sync keeps its queue and the old highwatermark, and the next run finishes it', async () => {
  const { db, secret, id } = setup('resume');
  const s = fakeSteam();
  s.days['2026/08/01'] = [{ id: 1, rec: rec('1.0000') }];
  s.days['2026/08/02'] = [{ id: 1, rec: rec('2.0000') }];
  s.days['2026/08/03'] = [{ id: 1, rec: rec('3.0000') }];
  s.changes.push({ from: '0', dates: ['2026/08/01', '2026/08/02', '2026/08/03'], next: '77' });
  s.failOn = '2026%2F08%2F02';
  await assert.rejects(syncStudio(db, secret, id, { fetchJson: s.fetchJson }), /503/);
  assert.strictEqual(db.prepare('SELECT highwatermark FROM sync_state WHERE studio_id = ?').get(id).highwatermark, '0');
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM sync_queue WHERE studio_id = ?').get(id).n, 2);
  assert.strictEqual(db.prepare("SELECT status FROM sync_runs WHERE studio_id = ? ORDER BY id DESC").get(id).status, 'failed');
  s.failOn = null;
  const r = await syncStudio(db, secret, id, { fetchJson: s.fetchJson });
  assert.deepStrictEqual(r, { status: 'ok', dates: 2, rows: 2, left: 0 });
  assert.strictEqual(monthlyReport(db, id)[0].net_usd, 6);
  assert.strictEqual(db.prepare('SELECT highwatermark FROM sync_state WHERE studio_id = ?').get(id).highwatermark, '77');
});

test('a long first sync can stop after some dates and continue later', async () => {
  const { db, secret, id } = setup('partial');
  const s = fakeSteam();
  const dates = ['2026/01/01', '2026/01/02', '2026/01/03', '2026/01/04'];
  dates.forEach((d) => { s.days[d] = [{ id: 1, rec: rec('1.0000') }]; });
  s.changes.push({ from: '0', dates, next: '9' });
  assert.deepStrictEqual(await syncStudio(db, secret, id, { fetchJson: s.fetchJson, maxDates: 3 }), { status: 'partial', dates: 3, rows: 3, left: 1 });
  assert.strictEqual(db.prepare('SELECT highwatermark FROM sync_state WHERE studio_id = ?').get(id).highwatermark, '0');
  assert.deepStrictEqual(await syncStudio(db, secret, id, { fetchJson: s.fetchJson }), { status: 'ok', dates: 1, rows: 1, left: 0 });
  assert.strictEqual(db.prepare('SELECT highwatermark FROM sync_state WHERE studio_id = ?').get(id).highwatermark, '9');
});

test('the Steam key is encrypted at rest and bound to its studio', async () => {
  const { db, secret, id, dbFile } = setup('crypto');
  db.close();
  for (const f of [dbFile, dbFile + '-wal']) if (fs.existsSync(f)) assert.ok(!fs.readFileSync(f).includes(Buffer.from(KEY)), 'no plain key in ' + path.basename(f));
  const db2 = open(dbFile);
  const blob = db2.prepare('SELECT key_enc, key_hint FROM steam_keys WHERE studio_id = ?').get(id);
  assert.strictEqual(blob.key_hint, '6789');
  assert.strictEqual(secretLib.decrypt(secret, blob.key_enc, 'studio:' + id), KEY);
  assert.throws(() => secretLib.decrypt(secret, blob.key_enc, 'studio:' + (id + 1)));
  assert.throws(() => secretLib.decrypt(Buffer.alloc(32, 7), blob.key_enc, 'studio:' + id));
  db2.close();
});

test('a new key restarts the sync from the beginning; deleting a studio removes all its data', async () => {
  const { db, secret, id } = setup('delete');
  const s = fakeSteam();
  s.days['2026/08/03'] = [{ id: 1, rec: rec('5.0000') }];
  s.changes.push({ from: '0', dates: ['2026/08/03'], next: '5' });
  await syncStudio(db, secret, id, { fetchJson: s.fetchJson });
  studios.setKey(db, secret, id, KEY);
  assert.strictEqual(db.prepare('SELECT highwatermark FROM sync_state WHERE studio_id = ?').get(id).highwatermark, '0');
  assert.strictEqual(studios.deleteStudio(db, id), 1);
  for (const t of ['steam_keys', 'sync_state', 'sales', 'steam_names', 'steam_discounts', 'sync_runs', 'sync_queue']) {
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM ' + t).get().n, 0, t + ' emptied');
  }
});

test('input checks and error messages never contain the key', async () => {
  const { db, secret, id } = setup('checks');
  assert.throws(() => studios.addStudio(db, '', 'a@b.co'), /name/);
  assert.throws(() => studios.addStudio(db, 'X', 'nope'), /email/);
  assert.throws(() => studios.setKey(db, secret, id, 'short'), /Steam Web API key/);
  const leak = async () => { throw new Error('boom at https://partner.steam-api.com/x?key=' + KEY + '&date=1'); };
  await assert.rejects(syncStudio(db, secret, id, { fetchJson: leak }), (e) => !e.message.includes(KEY));
  const logged = db.prepare('SELECT error FROM sync_runs WHERE studio_id = ? ORDER BY id DESC').get(id).error;
  assert.ok(!logged.includes(KEY));
  const fake = async () => ({ status: 403 });
  await assert.rejects(steam.fetchJson('https://partner.steam-api.com/?key=' + KEY, { fetchImpl: fake, retries: 0 }), (e) => /refused the key/.test(e.message) && !e.message.includes(KEY));
  assert.strictEqual(steam.usd4('260.1448'), 2601448);
  assert.strictEqual(steam.usd4('-25.5322'), -255322);
});

(async () => {
  for (const [name, fn] of tests) {
    try { await fn(); passed++; } catch (e) { console.error('FAIL: ' + name + '\n', e); process.exitCode = 1; }
  }
  console.log('app sync tests: ' + passed + ' of ' + tests.length + ' passed');
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* Windows keeps open database files locked */ }
})();
