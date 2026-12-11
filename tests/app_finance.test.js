// Tests for the Finances data layer (app/lib/finance.js), Steam's extra sales fields and the demo's sample sales.
// Run: node tests/app_finance.test.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { open } = require('../app/lib/db');
const secretLib = require('../app/lib/secret');
const studios = require('../app/lib/studios');
const steam = require('../app/lib/steam');
const { syncStudio } = require('../app/lib/sync');
const demo = require('../app/lib/demo');
const revenue = require('../app/lib/revenue');
const fin = require('../app/lib/finance');

const KEY = 'ABCDEF0123456789ABCDEF0123456789';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-finance-'));
const secretFile = path.join(tmp, 'secret.key');
secretLib.createSecretFile(secretFile);
const secret = secretLib.loadSecret(secretFile);
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

/* ---------- Fixtures: two studios with hand-made Steam rows ---------- */
const db = open(path.join(tmp, 'finance.db'));
const A = studios.addStudio(db, 'Moth Games', 'lead@moth.example');
const B = studios.addStudio(db, 'Other Studio', 'boss@other.example');
const gameA = db.prepare('SELECT * FROM games WHERE studio_id = ?').get(A);   // all apps
const g480 = Number(db.prepare("INSERT INTO games (studio_id, name, apps, steam_cut_pct, usd_rate, created_at) VALUES (?, 'Space Game', '480', 30, 0.9, 'x')").run(A).lastInsertRowid);
const g999 = Number(db.prepare("INSERT INTO games (studio_id, name, apps, created_at) VALUES (?, 'Other Game', '999', 'x')").run(A).lastInsertRowid);
const gameB = db.prepare('SELECT * FROM games WHERE studio_id = ?').get(B);

const insert = db.prepare(`INSERT INTO sales (studio_id, date, line_item_type, appid, packageid, country, platform, currency, net_units,
  gross_usd4, returns_usd4, tax_usd4, net_usd4, gross_units, returned_units, activated_units, discount_pct, discount_id, sale_type)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
function sale(studio, r) {
  r = Object.assign({ type: 'Package', pkg: '1001', app: '480', country: 'DE', platform: 'Windows', cur: 'EUR', gross: 0, returns: 0, tax: 0, net: 0,
    gu: 0, ru: 0, nu: 0, au: 0, pct: 0, did: '', st: 'Steam' }, r);
  insert.run(studio, r.date, r.type, r.app, r.pkg, r.country, r.platform, r.cur, r.nu, r.gross, r.returns, r.tax, r.net, r.gu, r.ru, r.au, r.pct, r.did, r.st);
}
// Studio A (money in usd4: 1,000,000 = $100)
sale(A, { date: '2026-03-02', gross: 1000000, returns: -100000, tax: 150000, net: 750000, gu: 5, ru: 1, nu: 4 });                        // a Monday
sale(A, { date: '2026-03-04', country: 'US', platform: 'Mac', cur: 'USD', gross: 505000, tax: 25000, net: 480000, gu: 3, nu: 3, pct: 25, did: '77' });
sale(A, { date: '2026-03-10', app: '999', pkg: '2002', country: 'FR', platform: 'Linux', gross: 200000, returns: -50000, tax: 30000, net: 120000, gu: 2, ru: 1, nu: 1 });
sale(A, { date: '2026-04-15', platform: 'Unknown', cur: '', au: 7, st: 'Retail' });                                                      // keys only
sale(A, { date: '2026-01-10', type: 'MicroTxn', pkg: '', country: 'US', platform: '', cur: 'USD', gross: 99999, net: 99999, gu: 1, nu: 1 });
// Studio B: same dates, same IDs, must never show up for A
sale(B, { date: '2026-03-03', gross: 10000000, net: 10000000, gu: 50, nu: 50, did: '77', pct: 50 });
sale(B, { date: '2026-05-01', gross: 10000000, net: 10000000, gu: 50, nu: 50 });
const nameIns = db.prepare('INSERT INTO steam_names (studio_id, kind, steam_id, name) VALUES (?,?,?,?)');
nameIns.run(A, 'app', '480', 'Space Game'); nameIns.run(A, 'package', '1001', 'Space Game Standard'); nameIns.run(A, 'app', '999', 'Other Game');
nameIns.run(B, 'package', '1001', 'B secret package'); nameIns.run(B, 'app', '999', 'B secret app');
db.prepare("INSERT INTO steam_discounts (studio_id, discount_id, name) VALUES (?, '77', 'Spring Sale'), (?, '77', 'B secret sale')").run(A, B);

const march = { from: '2026-03-01', to: '2026-03-31', apps: null };

/* ---------- Steam fields ---------- */

test('saleRows maps Steam\'s units, discount and sale type fields, and missing fields become 0 or empty', () => {
  const day = { date: '2026/03/04', results: [
    { line_item_type: 'Package', packageid: 1001, primary_appid: 480, package_sale_type: 'Steam', country_code: 'US', platform: 'Windows', currency: 'USD',
      gross_units_sold: 6, gross_units_returned: 1, net_units_sold: 5, gross_sales_usd: '60.0000', gross_returns_usd: '-10.0000', net_tax_usd: '5.0000',
      net_sales_usd: '45.0000', combined_discount_id: 8001, total_discount_percentage: 20 },
    { line_item_type: 'Package', packageid: 1001, primary_appid: 480, package_sale_type: 'Retail', country_code: 'DE', platform: 'Unknown', gross_units_activated: 12 },
    { line_item_type: 'Package', packageid: 1001, primary_appid: 480, combined_discount_id: 8002 },   // percentage only in combined_discount_info
    { line_item_type: 'MicroTxn', appid: 480, net_units_sold: 2, combined_discount_id: 0 }
  ], discountPcts: { 8002: 40 } };
  const rows = steam.saleRows(day);
  assert.deepStrictEqual([rows[0].gross_units, rows[0].returned_units, rows[0].activated_units, rows[0].discount_pct, rows[0].discount_id, rows[0].sale_type],
    [6, 1, 0, 20, '8001', 'Steam']);
  assert.deepStrictEqual([rows[1].gross_units, rows[1].activated_units, rows[1].discount_pct, rows[1].discount_id, rows[1].sale_type, rows[1].gross_usd4], [0, 12, 0, '', 'Retail', 0]);
  assert.strictEqual(rows[2].discount_pct, 40);
  assert.deepStrictEqual([rows[3].gross_units, rows[3].returned_units, rows[3].discount_pct, rows[3].discount_id, rows[3].sale_type], [0, 0, 0, '', '']);
  assert.strictEqual(steam.saleRows({ date: '2026-03-04', results: [{ total_discount_percentage: 0.35 }] })[0].discount_pct, 35);
});

test('discount names come from combined_discount_info, or are built from discount_info', () => {
  const names = {}, pcts = {};
  steam.discountInfo({
    discount_info: [{ discountid: 5, discount_description: 'Summer Sale' }, { discountid: 6, discount_description: 'Bundle' }],
    combined_discount_info: [{ combined_discount_id: 900, combined_discount_name: 'Summer Sale 2026', total_discount_percentage: 30, discount_ids: [5] },
      { combined_discount_id: 901, total_discount_percentage: 45, discount_ids: [5, 6] }, { combined_discount_id: 0, combined_discount_name: 'nothing' }]
  }, names, pcts);
  assert.deepStrictEqual(names, { 900: 'Summer Sale 2026', 901: 'Summer Sale + Bundle' });
  assert.deepStrictEqual(pcts, { 900: 30, 901: 45 });
  const n2 = {};
  steam.discountInfo({ discount_info: [{ discountid: 7, discount_description: 'Weeklong Deal' }] }, n2, {});
  assert.deepStrictEqual(n2, { 7: 'Weeklong Deal' });
  steam.discountInfo({}, n2, {});   // nothing at all is fine
});

test('a sync saves the new columns and discount names', async () => {
  const sdb = open(path.join(tmp, 'sync.db'));
  const id = studios.addStudio(sdb, 'Sync Studio', 'sync@moth.example');
  studios.setKey(sdb, secret, id, KEY);
  const fetchJson = async (url) => {
    const q = Object.fromEntries(new URL(url).searchParams);
    if (url.includes('GetChangedDatesForPartner')) return { response: q.highwatermark === '0' ? { dates: ['2026/07/15'], result_highwatermark: '9' } : { dates: [], result_highwatermark: q.highwatermark } };
    if (q.highwatermark_id !== '0') return { response: { results: [], max_id: q.highwatermark_id } };
    return { response: {
      results: [{ line_item_type: 'Package', packageid: 1001, primary_appid: 480, package_sale_type: 'Steam', country_code: 'DE', platform: 'Windows', currency: 'EUR',
        gross_units_sold: 4, gross_units_returned: 1, net_units_sold: 3, gross_sales_usd: '40.0000', gross_returns_usd: '-10.0000', net_tax_usd: '4.0000',
        net_sales_usd: '26.0000', combined_discount_id: 3001 },
      { line_item_type: 'Package', packageid: 1001, primary_appid: 480, package_sale_type: 'Retail', country_code: 'US', platform: 'Unknown', gross_units_activated: 3 }],
      app_info: [{ appid: 480, app_name: 'Space Game' }], package_info: [{ packageid: 1001, package_name: 'Space Game Standard' }],
      combined_discount_info: [{ combined_discount_id: 3001, combined_discount_name: 'Summer Sale', total_discount_percentage: 25, discount_ids: [1] }],
      max_id: '2'
    } };
  };
  assert.deepStrictEqual(await syncStudio(sdb, secret, id, { fetchJson }), { status: 'ok', dates: 1, rows: 2, left: 0 });
  const rows = sdb.prepare('SELECT * FROM sales WHERE studio_id = ? ORDER BY id').all(id);
  assert.deepStrictEqual(rows.map((r) => [r.gross_units, r.returned_units, r.activated_units, r.discount_pct, r.discount_id, r.sale_type]),
    [[4, 1, 0, 25, '3001', 'Steam'], [0, 0, 3, 0, '', 'Retail']]);
  assert.strictEqual(sdb.prepare('SELECT name FROM steam_discounts WHERE studio_id = ? AND discount_id = ?').get(id, '3001').name, 'Summer Sale');
  const f = fin.filterFor(sdb, id, { period: 'all' });
  assert.deepStrictEqual(fin.saleEvents(sdb, id, f).map((e) => [e.name, e.gross4, e.discountPct]), [['Summer Sale', 400000, 25]]);
  assert.strictEqual(fin.info(sdb, id).refilling, false);
  studios.deleteStudio(sdb, id);
  assert.strictEqual(sdb.prepare('SELECT COUNT(*) AS n FROM steam_discounts').get().n, 0, 'deleting a studio deletes its discount names');
  sdb.close();
});

test('the migration adds the columns to an old database and queues one full re-download for studios with a key', () => {
  const file = path.join(tmp, 'old.db');
  let odb = open(file);
  const keyed = studios.addStudio(odb, 'Keyed', 'keyed@moth.example');
  const keyless = studios.addStudio(odb, 'Keyless', 'keyless@moth.example');
  studios.setKey(odb, secret, keyed, KEY);
  odb.prepare("UPDATE sync_state SET highwatermark = '55', pending_highwatermark = '60', last_ok_at = '2026-08-01T00:00:00Z' WHERE studio_id = ?").run(keyed);
  odb.prepare("INSERT INTO sync_state (studio_id, highwatermark) VALUES (?, '7')").run(keyless);
  odb.prepare("INSERT INTO sync_queue (studio_id, steam_date) VALUES (?, '2026/07/01')").run(keyed);
  odb.prepare("INSERT INTO sales (studio_id, date, line_item_type, appid, packageid, country, platform, currency, net_units, gross_usd4, returns_usd4, tax_usd4, net_usd4) VALUES (?, '2026-07-01', 'Package', '480', '1001', 'DE', 'Windows', 'EUR', 1, 100000, 0, 0, 100000)").run(keyed);
  odb.close();
  // Make it look like a database from before: the sales table without the new columns
  const raw = new DatabaseSync(file);
  for (const c of ['gross_units', 'returned_units', 'activated_units', 'discount_pct', 'discount_id', 'sale_type']) raw.exec('ALTER TABLE sales DROP COLUMN ' + c);
  raw.close();
  odb = open(file);
  const cols = odb.prepare('PRAGMA table_info(sales)').all().map((c) => c.name);
  for (const c of ['gross_units', 'returned_units', 'activated_units', 'discount_pct', 'discount_id', 'sale_type']) assert.ok(cols.includes(c), c + ' added');
  const old = odb.prepare('SELECT * FROM sales WHERE studio_id = ?').get(keyed);
  assert.deepStrictEqual([old.net_usd4, old.gross_units, old.discount_pct, old.discount_id, old.sale_type], [100000, 0, 0, '', '']);   // old rows keep working
  const st = odb.prepare('SELECT * FROM sync_state WHERE studio_id = ?').get(keyed);
  assert.deepStrictEqual([st.highwatermark, st.pending_highwatermark, st.last_ok_at], ['0', null, '2026-08-01T00:00:00Z']);
  assert.strictEqual(odb.prepare('SELECT COUNT(*) AS n FROM sync_queue WHERE studio_id = ?').get(keyed).n, 0);
  assert.strictEqual(odb.prepare('SELECT highwatermark FROM sync_state WHERE studio_id = ?').get(keyless).highwatermark, '7');
  assert.deepStrictEqual(fin.info(odb, keyed), { connected: true, lastOk: '2026-08-01T00:00:00Z', refilling: true, hasData: true });
  // Once the refill is done, opening the database again doesn't start another
  odb.prepare("UPDATE sync_state SET highwatermark = '99' WHERE studio_id = ?").run(keyed);
  odb.close();
  odb = open(file);
  assert.strictEqual(odb.prepare('SELECT highwatermark FROM sync_state WHERE studio_id = ?').get(keyed).highwatermark, '99');
  assert.strictEqual(fin.info(odb, keyed).refilling, false);
  odb.close();
});

/* ---------- Filters ---------- */

test('range and filters: periods end at the last date with data, bad input falls back', () => {
  assert.deepStrictEqual(fin.range(db, A), { first: '2026-01-10', last: '2026-04-15' });
  assert.deepStrictEqual(fin.range(db, A, ['999']), { first: '2026-03-10', last: '2026-03-10' });
  let f = fin.filterFor(db, A, {});
  assert.deepStrictEqual([f.from, f.to, f.apps, f.game, f.period, f.gameName], ['2026-01-16', '2026-04-15', null, 'all', '90d', 'All games']);
  assert.match(f.label, /Last 90 days/);
  assert.deepStrictEqual(pickFT(fin.filterFor(db, A, { period: '30d' })), ['2026-03-17', '2026-04-15']);
  assert.deepStrictEqual(pickFT(fin.filterFor(db, A, { period: '12m' })), ['2025-04-16', '2026-04-15']);
  assert.deepStrictEqual(pickFT(fin.filterFor(db, A, { period: 'ytd' })), ['2026-01-01', '2026-04-15']);
  assert.deepStrictEqual(pickFT(fin.filterFor(db, A, { period: 'all' })), ['2026-01-10', '2026-04-15']);
  assert.deepStrictEqual(pickFT(fin.filterFor(db, A, { period: 'custom', from: '2026-03-01', to: '2026-03-31' })), ['2026-03-01', '2026-03-31']);
  assert.deepStrictEqual(pickFT(fin.filterFor(db, A, { period: 'custom', from: '2026-03-31', to: '2026-03-01' })), ['2026-03-01', '2026-03-31']);   // swapped
  assert.deepStrictEqual(pickFT(fin.filterFor(db, A, { period: 'custom', from: '2026-03-01' })), ['2026-03-01', '2026-04-15']);
  f = fin.filterFor(db, A, { period: 'custom', from: '2026-02-30', to: 'nope' });
  assert.deepStrictEqual([f.period, f.from, f.to], ['90d', '2026-01-16', '2026-04-15']);
  for (const bad of [{ period: 'forever' }, { period: '<script>' }, { game: 'abc' }, { game: '-1' }, { game: String(gameB.id) }, null, { game: { x: 1 }, period: ['30d'] }]) {
    f = fin.filterFor(db, A, bad);
    assert.strictEqual(f.game, 'all'); assert.strictEqual(f.apps, null);
    assert.deepStrictEqual([f.period, f.from, f.to], ['90d', '2026-01-16', '2026-04-15']);
  }
  f = fin.filterFor(db, A, { game: String(g480), period: '30d' });
  assert.deepStrictEqual([f.game, f.gameName, f.apps, f.from, f.to], [g480, 'Space Game', ['480'], '2026-03-17', '2026-04-15']);
  f = fin.filterFor(db, A, { game: g999 });                                 // its own last date
  assert.deepStrictEqual([f.apps, f.from, f.to], [['999'], '2025-12-11', '2026-03-10']);
  assert.strictEqual(fin.filterFor(db, A, { game: gameA.id }).apps, null);  // a game without app IDs counts every app
  // A studio without sales: today's date, and sums of zero
  const empty = studios.addStudio(db, 'Empty', 'empty@moth.example');
  f = fin.filterFor(db, empty, { period: 'all' });
  assert.strictEqual(f.to, new Date().toISOString().slice(0, 10));
  assert.strictEqual(f.from, f.to);
  const t = fin.totals(db, empty, f);
  assert.deepStrictEqual([t.gross4, t.net4, t.refundRate, t.days], [0, 0, null, 1]);
  assert.deepStrictEqual(fin.info(db, empty), { connected: false, lastOk: null, refilling: false, hasData: false });
});
const pickFT = (f) => [f.from, f.to];

test('previous period has the same length and ends the day before', () => {
  const p = fin.previous(Object.assign({ label: 'x', game: 'all', period: 'custom' }, march));
  assert.deepStrictEqual([p.from, p.to, p.apps, p.game], ['2026-01-29', '2026-02-28', null, 'all']);
  assert.match(p.label, /Previous 31 days/);
  const q = fin.previous({ from: '2026-01-10', to: '2026-04-15', apps: ['480'] });
  assert.deepStrictEqual([q.from, q.to, q.apps], ['2025-10-06', '2026-01-09', ['480']]);
  assert.strictEqual(fin.totals(db, A, p).gross4, 0);
});

test('autoStep: days up to 62, weeks up to 26, then months', () => {
  const span = (n) => ({ from: '2026-01-01', to: new Date(Date.UTC(2026, 0, n)).toISOString().slice(0, 10) });
  assert.deepStrictEqual([1, 62, 63, 182, 183, 365].map((n) => fin.autoStep(span(n))), ['day', 'day', 'week', 'week', 'month', 'month']);
});

/* ---------- Sums ---------- */

test('totals match the hand-computed fixture, and refunds are positive amounts', () => {
  assert.deepStrictEqual(fin.totals(db, A, march), {
    gross4: 1705000, returns4: 150000, tax4: 205000, net4: 1350000, grossUnits: 10, returnedUnits: 2, netUnits: 8, activatedUnits: 0,
    refundRate: 150000 / 1705000, discounted4: 505000, days: 31
  });
  const space = fin.totals(db, A, Object.assign({}, march, { apps: ['480'] }));
  assert.deepStrictEqual([space.gross4, space.returns4, space.net4, space.netUnits], [1505000, 100000, 1230000, 7]);
  const april = fin.totals(db, A, { from: '2026-04-01', to: '2026-04-30', apps: null });
  assert.deepStrictEqual([april.activatedUnits, april.gross4, april.refundRate, april.days], [7, 0, null, 30]);
  const all = fin.totals(db, A, fin.filterFor(db, A, { period: 'all' }));
  assert.strictEqual(all.net4, 1350000 + 99999);
});

test('studio isolation: another studio\'s rows, names and discounts never count', () => {
  const wide = { from: '2000-01-01', to: '2100-12-31', apps: null };
  assert.strictEqual(fin.totals(db, A, wide).gross4, 1705000 + 99999);
  assert.strictEqual(fin.totals(db, B, wide).gross4, 20000000);
  assert.ok(!fin.byProduct(db, A, wide).some((p) => /B secret/.test(p.name)));
  assert.deepStrictEqual(fin.saleEvents(db, A, wide).map((e) => [e.name, e.gross4]), [['Spring Sale', 505000]]);
  assert.deepStrictEqual(fin.saleEvents(db, B, wide).map((e) => [e.name, e.gross4]), [['B secret sale', 10000000]]);
  assert.strictEqual(fin.rows(db, A, wide).length, 5);
  assert.ok(!JSON.stringify(fin.rows(db, A, wide)).includes('B secret'));
  assert.strictEqual(fin.range(db, B).last, '2026-05-01');
  assert.strictEqual(fin.info(db, B).hasData, true);
  assert.strictEqual(fin.filterFor(db, B, { game: String(g480) }).game, 'all');   // A's game isn't B's
});

test('series are zero-filled per day, Monday week and month', () => {
  const days = fin.series(db, A, march, 'day');
  assert.strictEqual(days.length, 31);
  assert.strictEqual(days[0].period, '2026-03-01');
  assert.deepStrictEqual(days[1], { period: '2026-03-02', gross4: 1000000, returns4: 100000, tax4: 150000, net4: 750000, grossUnits: 5, returnedUnits: 1, netUnits: 4 });
  assert.deepStrictEqual(days[2], { period: '2026-03-03', gross4: 0, returns4: 0, tax4: 0, net4: 0, grossUnits: 0, returnedUnits: 0, netUnits: 0 });
  assert.strictEqual(days.reduce((a, d) => a + d.net4, 0), 1350000);
  const weeks = fin.series(db, A, march, 'week');
  assert.deepStrictEqual(weeks.map((w) => w.period), ['2026-02-23', '2026-03-02', '2026-03-09', '2026-03-16', '2026-03-23', '2026-03-30']);
  assert.deepStrictEqual(weeks.map((w) => w.gross4), [0, 1505000, 200000, 0, 0, 0]);
  const months = fin.series(db, A, { from: '2026-01-01', to: '2026-04-30', apps: null }, 'month');
  assert.deepStrictEqual(months.map((m) => [m.period, m.net4, m.netUnits]), [['2026-01', 99999, 1], ['2026-02', 0, 0], ['2026-03', 1350000, 8], ['2026-04', 0, 0]]);
  const across = fin.series(db, A, { from: '2025-11-15', to: '2026-02-03', apps: null }, 'month');
  assert.deepStrictEqual(across.map((m) => m.period), ['2025-11', '2025-12', '2026-01', '2026-02']);
  assert.strictEqual(fin.series(db, A, march).length, 31);   // no step: autoStep
});

test('breakdowns by country, platform, product and discount', () => {
  assert.deepStrictEqual(fin.byCountry(db, A, march).map((c) => [c.country, c.name, c.net4, c.returns4, c.netUnits]),
    [['DE', 'Germany', 750000, 100000, 4], ['US', 'United States', 480000, 0, 3], ['FR', 'France', 120000, 50000, 1]]);
  const top = fin.byCountry(db, A, march, 1);
  assert.deepStrictEqual(top.map((c) => [c.country, c.name, c.gross4, c.net4, c.grossUnits, c.returnedUnits]),
    [['DE', 'Germany', 1000000, 750000, 5, 1], ['other', 'Other countries', 705000, 600000, 5, 1]]);
  assert.deepStrictEqual(fin.byCountry(db, A, { from: '2026-04-01', to: '2026-04-30', apps: null }), []);   // keys only: no sales
  assert.deepStrictEqual(fin.byPlatform(db, A, march).map((p) => [p.platform, p.label, p.net4, p.netUnits]),
    [['windows', 'Windows', 750000, 4], ['macos', 'macOS', 480000, 3], ['linux', 'Linux', 120000, 1]]);
  assert.deepStrictEqual(['Windows', 'Mac', 'MacOS', 'Linux', 'SteamOS', 'Unknown', ''].map((p) => fin.platformOf(p)[1]),
    ['Windows', 'macOS', 'macOS', 'Linux', 'Linux', 'Other/unknown', 'Other/unknown']);
  const all = fin.filterFor(db, A, { period: 'all' });
  assert.deepStrictEqual(fin.byProduct(db, A, all).map((p) => [p.name, p.appid, p.packageid, p.lineItemType, p.net4, p.activatedUnits]), [
    ['Space Game Standard', '480', '1001', 'Package', 1230000, 7],
    ['Other Game', '999', '2002', 'Package', 120000, 0],      // no package name: the app's
    ['Space Game', '480', '', 'MicroTxn', 99999, 0]
  ]);
  assert.deepStrictEqual(fin.byDiscount(db, A, march).map((d) => [d.discountPct, d.gross4, d.net4, d.grossUnits]), [[0, 1200000, 870000, 7], [25, 505000, 480000, 3]]);
  assert.deepStrictEqual(fin.saleEvents(db, A, march), [{ discountId: '77', name: 'Spring Sale', gross4: 505000, net4: 480000, grossUnits: 3, returns4: 0, netUnits: 3,
    first: '2026-03-04', last: '2026-03-04', discountPct: 25 }]);
  assert.deepStrictEqual(fin.saleEvents(db, A, { from: '2026-04-01', to: '2026-04-30', apps: null }), []);
  assert.strictEqual(fin.countryName('xx'), 'XX');
  assert.strictEqual(fin.countryName(''), 'Unknown');
});

test('CSV rows: one per stored row, names joined, USD with two decimals', () => {
  const rows = fin.rows(db, A, march);
  assert.strictEqual(rows.length, 3);
  assert.deepStrictEqual(rows[0], { date: '2026-03-02', appid: '480', app_name: 'Space Game', packageid: '1001', package_name: 'Space Game Standard',
    line_item_type: 'Package', country: 'DE', platform: 'Windows', currency: 'EUR', gross_units: 5, returned_units: 1, net_units: 4, activated_units: 0,
    discount_pct: 0, gross_usd: '100.00', returns_usd: '-10.00', tax_usd: '15.00', net_usd: '75.00' });
  const jan = fin.rows(db, A, { from: '2026-01-01', to: '2026-01-31', apps: null });
  assert.deepStrictEqual([jan[0].net_usd, jan[0].package_name, jan[0].line_item_type], ['10.00', '', 'MicroTxn']);
  assert.deepStrictEqual([fin.usd(0), fin.usd(49), fin.usd(50), fin.usd(-12345), fin.usd(123456789)], ['0.00', '0.00', '0.01', '-1.23', '12345.68']);
});

test('payout: Steam\'s cut of net sales and the rest in the game\'s currency', () => {
  const t = fin.totals(db, A, march);
  const game = db.prepare('SELECT * FROM games WHERE id = ?').get(g480);
  assert.deepStrictEqual(fin.payout(t, revenue.settings(db, game)), { steamCut4: 405000, payoutUsd4: 945000, payout: 8505, cutPct: 30, usdRate: 0.9, currency: '€' });
  const d = fin.payout(t);
  assert.deepStrictEqual([d.steamCut4, d.payoutUsd4, d.payout, d.cutPct, d.usdRate], [405000, 945000, 9450, 30, 1]);
  assert.strictEqual(fin.payout(t, { steam_cut_pct: 25, usd_rate: 'x' }).steamCut4, 337500);
  assert.strictEqual(fin.payout({ net4: 0 }, {}).payout, 0);
});

test('info: connected, last good sync and a refill in progress', () => {
  assert.deepStrictEqual(fin.info(db, A), { connected: false, lastOk: null, refilling: false, hasData: true });
  studios.setKey(db, secret, A, KEY);                 // a new key downloads everything again
  assert.strictEqual(fin.info(db, A).refilling, true);
  db.prepare("UPDATE sync_state SET highwatermark = '12', last_ok_at = '2026-04-16T06:00:00Z' WHERE studio_id = ?").run(A);
  assert.deepStrictEqual(fin.info(db, A), { connected: true, lastOk: '2026-04-16T06:00:00Z', refilling: false, hasData: true });
  assert.strictEqual(fin.info(db, B).connected, false);
});

/* ---------- Demo ---------- */

test('a demo studio gets six months of sample Steam sales that match its typed revenue', () => {
  const ddb = open(path.join(tmp, 'demo.db'));
  const id = demo.create(ddb, Date.parse('2026-12-11T10:00:00Z'));
  const f = fin.filterFor(ddb, id, { period: 'all' });
  assert.deepStrictEqual([f.from, f.to], ['2026-06-01', '2026-11-30']);
  const t = fin.totals(ddb, id, f);
  assert.ok(t.refundRate > 0.04 && t.refundRate < 0.08, 'refunds ' + t.refundRate);
  assert.ok(t.activatedUnits > 20 && t.grossUnits > 1000 && t.tax4 > 0 && t.discounted4 > 0);
  assert.ok(fin.byCountry(ddb, id, f, 50).length >= 18);
  assert.deepStrictEqual(fin.byPlatform(ddb, id, f).map((p) => p.label).sort(), ['Linux', 'Windows', 'macOS']);
  assert.strictEqual(fin.byProduct(ddb, id, f).length, 3);
  const events = fin.saleEvents(ddb, id, f);
  assert.ok(events.some((e) => /Sale 2026/.test(e.name) && e.discountPct === 25), 'a seasonal sale');
  // Launch spike: the first week sells more than any later week outside the sale
  const weeks = fin.series(ddb, id, f, 'week');
  assert.ok(weeks[0].grossUnits > weeks[10].grossUnits * 2);
  // The typed revenue stays, and each month's Steam payout is close to it
  const game = ddb.prepare('SELECT * FROM games WHERE studio_id = ?').get(id);
  const rev = revenue.rows(ddb, game);
  assert.strictEqual(rev.length, 6);
  for (const r of rev) {
    assert.strictEqual(r.receivedCents, r.overrideCents);
    assert.ok(Math.abs(r.steamPayoutCents / r.overrideCents - 1) < 0.15, r.month + ': ' + r.steamPayoutCents + ' vs ' + r.overrideCents);
  }
  assert.deepStrictEqual(fin.info(ddb, id), { connected: false, lastOk: null, refilling: false, hasData: true });
  assert.strictEqual(demo.cleanup(ddb, Date.now() + 48 * 3600e3), 1);
  assert.strictEqual(ddb.prepare('SELECT COUNT(*) AS n FROM sales').get().n, 0);
  assert.strictEqual(ddb.prepare('SELECT COUNT(*) AS n FROM steam_discounts').get().n, 0);
  ddb.close();
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e.stack || e).toString().split('\n').slice(0, 5).join('\n     ')); }
  }
  db.close();
  console.log('app finance tests: ' + (tests.length - failed) + ' of ' + tests.length + ' passed');
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* Windows keeps open database files locked */ }
  process.exit(failed ? 1 : 0);
})();
