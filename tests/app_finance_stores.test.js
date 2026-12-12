// Tests for itch.io and Epic Games Store sales on the Finances page (lib/finance.js and lib/pages-finance.js, store filter).
// Run: node tests/app_finance_stores.test.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { open } = require('../app/lib/db');
const secretLib = require('../app/lib/secret');
const studios = require('../app/lib/studios');
const stores = require('../app/lib/stores');
const revenue = require('../app/lib/revenue');
const games = require('../app/lib/games');
const fin = require('../app/lib/finance');
const pf = require('../app/lib/pages-finance');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-finstores-'));
secretLib.createSecretFile(path.join(tmp, 'secret.key'));
const secret = secretLib.loadSecret(path.join(tmp, 'secret.key'));
const db = open(path.join(tmp, 'finstores.db'));
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

/* ---------- fixtures (money x 10,000: 10,000 = $1) ---------- */
const A = studios.addStudio(db, 'Moth Games', 'lead@moth.example');          // Steam, itch.io and Epic
const S = studios.addStudio(db, 'Steam Only', 'hi@steam.example');           // Steam only
const I = studios.addStudio(db, 'Itch Only', 'hi@itch.example');             // itch.io only
const B = studios.addStudio(db, 'No Steam', 'hi@nosteam.example');           // itch.io and Epic, no Steam
const g480 = Number(db.prepare("INSERT INTO games (studio_id, name, apps, steam_cut_pct, usd_rate, itch_cut_pct, created_at) VALUES (?, 'Space Game', '480', 30, 0.9, 20, 'x')").run(A).lastInsertRowid);
const g999 = Number(db.prepare("INSERT INTO games (studio_id, name, apps, created_at) VALUES (?, 'Other Game', '999', 'x')").run(A).lastInsertRowid);
const gameB = db.prepare('SELECT * FROM games WHERE studio_id = ?').get(B);

const steamIns = db.prepare(`INSERT INTO sales (studio_id, date, line_item_type, appid, packageid, country, platform, currency, net_units,
  gross_usd4, returns_usd4, tax_usd4, net_usd4, gross_units, returned_units, activated_units, discount_pct, discount_id, sale_type)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
function sale(studio, r) {
  r = Object.assign({ type: 'Package', pkg: '1001', app: '480', country: 'DE', platform: 'Windows', cur: 'EUR', gross: 0, returns: 0, tax: 0, net: 0,
    gu: 0, ru: 0, nu: 0, au: 0, pct: 0, did: '', st: 'Steam' }, r);
  steamIns.run(studio, r.date, r.type, r.app, r.pkg, r.country, r.platform, r.cur, r.nu, r.gross, r.returns, r.tax, r.net, r.gu, r.ru, r.au, r.pct, r.did, r.st);
}
const storeIns = db.prepare(`INSERT INTO store_sales (studio_id, store, date, product_id, product_name, country, platform, currency,
  gross_units, returned_units, net_units, gross4, returns4, tax4, net4) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
function other(studio, store, r) {
  r = Object.assign({ country: '', platform: '', cur: 'USD', gross: 0, returns: 0, tax: 0, net: 0, gu: 0, ru: 0, nu: 0 }, r);
  storeIns.run(studio, store, r.date, r.id, r.name, r.country, r.platform, r.cur, r.gu, r.ru, r.nu, r.gross, r.returns, r.tax, r.net);
}
function steamRows(studio) {
  sale(studio, { date: '2026-03-02', gross: 1000000, returns: -100000, tax: 150000, net: 750000, gu: 5, ru: 1, nu: 4, pct: 20, did: '77' });
  sale(studio, { date: '2026-03-10', app: '999', pkg: '2002', country: 'FR', platform: 'Linux', gross: 200000, returns: -50000, tax: 30000, net: 120000, gu: 2, ru: 1, nu: 1 });
  sale(studio, { date: '2026-03-11', platform: 'Unknown', cur: '', au: 4, st: 'Retail' });                     // key activations only
}
steamRows(A); steamRows(S);
const names = db.prepare('INSERT INTO steam_names (studio_id, kind, steam_id, name) VALUES (?,?,?,?)');
for (const st of [A, S]) { names.run(st, 'package', '1001', 'Space Game Standard'); names.run(st, 'app', '999', 'Other Game'); }
db.prepare("INSERT INTO steam_discounts (studio_id, discount_id, name) VALUES (?, '77', 'Spring Sale'), (?, '77', 'Spring Sale')").run(A, S);
// A's itch.io (one row in EUR, left out of the USD page) and Epic sales
other(A, 'itch', { date: '2026-03-05', id: 'i1', name: 'Moth Game', gross: 50000, net: 50000, gu: 2, nu: 2 });
other(A, 'itch', { date: '2026-03-06', id: 'i2', name: 'Moth Soundtrack', gross: 20000, returns: 10000, net: 10000, gu: 1, ru: 1 });
other(A, 'itch', { date: '2026-03-07', id: 'i1', name: 'Moth Game', cur: 'EUR', gross: 30000, net: 30000, gu: 1, nu: 1 });
other(A, 'epic', { date: '2026-03-08', id: 'e1', name: 'Moth Game', country: 'DE', platform: 'Windows', gross: 400000, tax: 60000, net: 340000, gu: 2, nu: 2 });
other(A, 'epic', { date: '2026-03-12', id: 'e2', name: 'Other Epic', country: 'US', gross: 100000, net: 100000, gu: 1, nu: 1 });
// I: itch.io only. B: itch.io and Epic, with the same product ids as A and secret names
other(I, 'itch', { date: '2026-04-02', id: 'i1', name: 'Lonely Itch Game', gross: 70000, net: 70000, gu: 7, nu: 7 });
other(B, 'itch', { date: '2026-03-05', id: 'i1', name: 'B secret itch', gross: 9990000, net: 9990000, gu: 99, nu: 99 });
other(B, 'epic', { date: '2026-03-08', id: 'e1', name: 'B secret epic', gross: 8880000, net: 8880000, gu: 88, nu: 88 });
stores.setGameProducts(db, db.prepare('SELECT * FROM games WHERE id = ?').get(g480), 'itch', ['i1']);
stores.setGameProducts(db, db.prepare('SELECT * FROM games WHERE id = ?').get(g480), 'epic', ['e1']);
stores.setGameProducts(db, gameB, 'itch', ['i1']);

const march = (store) => Object.assign({ from: '2026-03-01', to: '2026-03-31', apps: null }, store ? { store } : {});
const marchQ = { period: 'custom', from: '2026-03-01', to: '2026-03-31' };
const sums = (t) => [t.gross4, t.returns4, t.tax4, t.net4, t.grossUnits, t.returnedUnits, t.netUnits, t.activatedUnits];
const owner = (id) => Object.assign({ role: 'owner' }, db.prepare('SELECT * FROM studios WHERE id = ?').get(id));
const page = (id, q) => pf.financePage(pf.view(db, owner(id), q), { studio: owner(id), csrf: 'x', games: games.list(db, id) });

/* ---------- sums per store ---------- */

test('totals for all stores, Steam, itch.io and Epic (USD rows only)', () => {
  assert.deepStrictEqual(sums(fin.totals(db, A, march('steam'))), [1200000, 150000, 180000, 870000, 7, 2, 5, 4]);
  assert.deepStrictEqual(sums(fin.totals(db, A, march('itch'))), [70000, 10000, 0, 60000, 3, 1, 2, 0]);
  assert.deepStrictEqual(sums(fin.totals(db, A, march('epic'))), [500000, 0, 60000, 440000, 3, 0, 3, 0]);
  const all = fin.totals(db, A, march('all'));
  assert.deepStrictEqual(sums(all), [1770000, 160000, 240000, 1370000, 13, 3, 10, 4]);
  assert.strictEqual(all.discounted4, 1000000);                 // only Steam has discounts
  assert.strictEqual(all.refundRate, 160000 / 1770000);
});

test('Steam numbers don\'t change when itch.io/Epic rows exist (store = steam, or no store at all)', () => {
  for (const fn of ['totals', 'series', 'byCountry', 'byPlatform', 'byProduct', 'byDiscount', 'saleEvents', 'rows']) {
    assert.deepStrictEqual(fin[fn](db, A, march('steam')), fin[fn](db, A, march()), fn);
    assert.deepStrictEqual(fin[fn](db, A, march('steam')), fin[fn](db, S, march('steam')), fn + ' same as a Steam-only studio');
  }
  assert.deepStrictEqual(fin.range(db, A), { first: '2026-03-02', last: '2026-03-11' });
  assert.strictEqual(fin.filterFor(db, A, {}).store, 'steam', 'callers without a store read Steam');
  assert.deepStrictEqual(fin.skipped(db, A, march('steam')), []);
});

test('a studio with Steam only: every store = all number is the same as Steam\'s', () => {
  const strip = (list, keys) => list.map((r) => Object.fromEntries(keys.map((k) => [k, r[k]])));
  for (const fn of ['totals', 'series', 'byCountry', 'byPlatform', 'byDiscount', 'saleEvents']) assert.deepStrictEqual(fin[fn](db, S, march('all')), fin[fn](db, S, march('steam')), fn);
  const pk = ['appid', 'packageid', 'lineItemType', 'name', 'gross4', 'returns4', 'net4', 'grossUnits', 'returnedUnits', 'netUnits', 'activatedUnits'];
  assert.deepStrictEqual(strip(fin.byProduct(db, S, march('all')), pk), fin.byProduct(db, S, march('steam')));
  const steamRow = fin.rows(db, S, march('steam'));
  assert.deepStrictEqual(strip(fin.rows(db, S, march('all')), Object.keys(steamRow[0])), steamRow);
  assert.deepStrictEqual(fin.range(db, S, null, { store: 'all' }), fin.range(db, S));
  const fa = fin.filterFor(db, S, {}, 'all'), fs1 = fin.filterFor(db, S, { store: 'steam' });
  assert.deepStrictEqual([fa.from, fa.to, fa.store], [fs1.from, fs1.to, 'all']);
  // The page and the CSV are the same as with store = steam (and as before other stores)
  const ids = (b) => b.replace(/chart-\d+-/g, 'chart-N-');                     // chart ids count up per render
  const p1 = page(S, Object.assign({}, marchQ)), p2 = page(S, Object.assign({ store: 'steam' }, marchQ));
  assert.strictEqual(ids(p1), ids(p2.replace(/&amp;store=steam/g, '')));
  assert.ok(!p1.includes('name="store"'), 'no store select with one store');
  assert.match(p1, /Your Steam sales as Steam reports them/);
  assert.ok(p1.includes('Steam&#39;s cut (estimate)') && p1.includes('$26.10'), 'Steam\'s 30% of $87.00');
  const c = pf.csv(db, S, marchQ);
  assert.strictEqual(c.filename, 'dioba-steam-2026-03-01-2026-03-31.csv');
  assert.match(c.body, /^﻿date,appid,app_name,packageid,package_name,line_item_type,country/);
});

test('series, byStore, byCountry, byPlatform and byProduct across stores', () => {
  const days = fin.series(db, A, march('all'), 'day');
  assert.strictEqual(days.length, 31);
  assert.deepStrictEqual([days[4].net4, days[6].net4, days[7].net4], [50000, 0, 340000]);       // Mar 5 itch, Mar 7 EUR left out, Mar 8 Epic
  assert.strictEqual(days.reduce((a, d) => a + d.net4, 0), 1370000);
  assert.deepStrictEqual(fin.series(db, A, march('itch'), 'month').map((m) => [m.period, m.net4, m.grossUnits]), [['2026-03', 60000, 3]]);
  assert.deepStrictEqual(fin.byStore(db, A, march('all')).map((s) => [s.store, s.label, s.net4, s.grossUnits]),
    [['steam', 'Steam', 870000, 7], ['itch', 'itch.io', 60000, 3], ['epic', 'Epic Games Store', 440000, 3]]);
  assert.deepStrictEqual(fin.byStore(db, A, march('steam')).map((s) => [s.store, s.net4]), [['steam', 870000]]);
  assert.deepStrictEqual(fin.byStore(db, A, march('epic')).map((s) => [s.store, s.net4]), [['epic', 440000]]);
  assert.deepStrictEqual(fin.byCountry(db, A, march('all')).map((c) => [c.country, c.name, c.net4]),
    [['DE', 'Germany', 1090000], ['FR', 'France', 120000], ['US', 'United States', 100000], ['', 'Unknown', 60000]]);
  assert.deepStrictEqual(fin.byCountry(db, A, march('epic')).map((c) => [c.country, c.net4]), [['DE', 340000], ['US', 100000]]);
  assert.deepStrictEqual(fin.byPlatform(db, A, march('all')).map((p) => [p.platform, p.net4]), [['windows', 1090000], ['other', 160000], ['linux', 120000]]);
  assert.deepStrictEqual(fin.byProduct(db, A, march('all')).map((p) => [p.store, p.name, p.net4]), [
    ['steam', 'Space Game Standard', 750000], ['epic', 'Epic Games Store · Moth Game', 340000], ['steam', 'Other Game', 120000],
    ['epic', 'Epic Games Store · Other Epic', 100000], ['itch', 'itch.io · Moth Game', 50000], ['itch', 'itch.io · Moth Soundtrack', 10000]]);
  assert.deepStrictEqual(fin.byProduct(db, A, march('itch')).map((p) => [p.name, p.productId, p.net4, p.returnedUnits]), [['Moth Game', 'i1', 50000, 0], ['Moth Soundtrack', 'i2', 10000, 1]]);
  // Discounts and sale events are Steam's only
  assert.deepStrictEqual(fin.byDiscount(db, A, march('all')), fin.byDiscount(db, A, march('steam')));
  assert.deepStrictEqual(fin.saleEvents(db, A, march('all')).map((e) => e.name), ['Spring Sale']);
  assert.deepStrictEqual([fin.byDiscount(db, A, march('itch')), fin.saleEvents(db, A, march('epic'))], [[], []]);
});

test('range and filters with a store: periods end at the last date of the stores read', () => {
  assert.deepStrictEqual(fin.range(db, A, null, { store: 'all' }), { first: '2026-03-02', last: '2026-03-12' });
  assert.deepStrictEqual(fin.range(db, A, null, { store: 'itch' }), { first: '2026-03-05', last: '2026-03-07' });   // the EUR day too
  const f = fin.filterFor(db, A, { period: 'all', store: 'epic' });
  assert.deepStrictEqual([f.store, f.from, f.to], ['epic', '2026-03-08', '2026-03-12']);
  const p = fin.previous(f);
  assert.deepStrictEqual([p.store, p.to], ['epic', '2026-03-07']);
});

test('game filter: the game\'s Steam apps and its itch.io/Epic products', () => {
  const f = fin.filterFor(db, A, Object.assign({ game: String(g480), store: 'all' }, marchQ));
  assert.deepStrictEqual([f.apps, f.prods], [['480'], { itch: ['i1'], epic: ['e1'] }]);
  assert.strictEqual(fin.totals(db, A, f).net4, 750000 + 50000 + 340000);
  assert.deepStrictEqual(fin.byProduct(db, A, f).map((p) => p.name), ['Space Game Standard', 'Epic Games Store · Moth Game', 'itch.io · Moth Game']);
  assert.deepStrictEqual(fin.skipped(db, A, f).map((s) => [s.store, s.currency, s.net4]), [['itch', 'EUR', 30000]]);
  // A game without a product list counts all of the studio's itch.io/Epic products (like empty Steam app IDs)
  const o = fin.filterFor(db, A, Object.assign({ game: String(g999), store: 'all' }, marchQ));
  assert.deepStrictEqual(o.prods, { itch: null, epic: null });
  assert.strictEqual(fin.totals(db, A, o).net4, 120000 + 60000 + 440000);
  assert.strictEqual(fin.totals(db, A, Object.assign({}, o, { store: 'epic' })).net4, 440000);
  // store = steam ignores products
  assert.strictEqual(fin.filterFor(db, A, { game: String(g480), store: 'steam' }).prods, null);
});

test('non-USD rows are left out of every sum, listed by skipped(), and the page says so', () => {
  assert.deepStrictEqual(fin.skipped(db, A, march('all')), [{ store: 'itch', label: 'itch.io', currency: 'EUR', rows: 1, gross4: 30000, net4: 30000 }]);
  assert.deepStrictEqual(fin.skipped(db, A, march('itch')), fin.skipped(db, A, march('all')));
  assert.deepStrictEqual(fin.skipped(db, A, march('epic')), []);
  assert.ok(!fin.rows(db, A, march('itch')).some((r) => r.currency !== 'USD'));
  const b = page(A, Object.assign({ store: 'itch' }, marchQ));
  assert.match(b, /<b>Left out:<\/b> itch\.io sales in EUR \(3\.00 EUR net, 1 row\)/);
  assert.ok(!page(A, Object.assign({ store: 'epic' }, marchQ)).includes('Left out'));
});

test('payout: each store\'s net less that store\'s cut, summed', () => {
  const game = db.prepare('SELECT * FROM games WHERE id = ?').get(g480);   // Steam 30%, itch.io 20%, Epic default 0%, 1 USD = 0.9
  const f = fin.filterFor(db, A, Object.assign({ game: String(g480), store: 'all' }, marchQ));
  const p = fin.payout(fin.totals(db, A, f), revenue.settings(db, game), fin.byStore(db, A, f));
  assert.deepStrictEqual([p.steamCut4, p.cut4, p.payoutUsd4, p.payout, p.cutPct, p.usdRate], [225000, 225000 + 10000, 1140000 - 235000, 8145, 30, 0.9]);
  assert.deepStrictEqual(p.cuts.map((c) => [c.store, c.cutPct, c.cut4, c.payoutUsd4]), [['steam', 30, 225000, 525000], ['itch', 20, 10000, 40000], ['epic', 0, 0, 340000]]);
  // Without a game: the stores' default cuts (Steam 30%, itch.io 10%, Epic 0%)
  const d = fin.payout(fin.totals(db, A, march('all')), {}, fin.byStore(db, A, march('all')));
  assert.deepStrictEqual([d.cut4, d.payoutUsd4], [261000 + 6000, 1370000 - 267000]);
  // Steam alone: the same numbers as the payout from before
  const s = fin.payout(fin.totals(db, A, march('steam')), {}, fin.byStore(db, A, march('steam')));
  const old = fin.payout(fin.totals(db, A, march('steam')), {});
  assert.deepStrictEqual([s.steamCut4, s.cut4, s.payoutUsd4, s.payout], [old.steamCut4, old.steamCut4, old.payoutUsd4, old.payout]);
  assert.ok(!('cuts' in old), 'payout without parts keeps its old shape');
});

test('CSV: a store column (and the store\'s product) when the studio has other stores', () => {
  const rows = (c) => c.body.replace(/^﻿/, '').trim().split('\r\n');
  let c = pf.csv(db, A, marchQ);
  assert.strictEqual(c.filename, 'dioba-sales-2026-03-01-2026-03-31.csv');
  let r = rows(c);
  assert.strictEqual(r[0], 'date,store,appid,app_name,packageid,package_name,product_id,product_name,line_item_type,country,platform,currency,gross_units,returned_units,net_units,activated_units,discount_pct,gross_usd,returns_usd,tax_usd,net_usd');
  assert.strictEqual(r.length, 1 + 3 + 2 + 2);                                     // Steam 3, itch.io 2 (USD), Epic 2
  assert.strictEqual(r[1], '2026-03-02,steam,480,,1001,Space Game Standard,,,Package,DE,Windows,EUR,5,1,4,0,20,100.00,-10.00,15.00,75.00');
  assert.ok(r.includes('2026-03-06,itch,,,,,i2,Moth Soundtrack,,,,USD,1,1,0,0,0,2.00,-1.00,0.00,1.00'), 'refunds negative, like Steam\'s');
  assert.ok(r.includes('2026-03-08,epic,,,,,e1,Moth Game,,DE,Windows,USD,2,0,2,0,0,40.00,0.00,6.00,34.00'));
  c = pf.csv(db, A, Object.assign({ store: 'itch' }, marchQ));
  assert.strictEqual(c.filename, 'dioba-itch-2026-03-01-2026-03-31.csv');
  assert.deepStrictEqual(rows(c).slice(1).map((l) => l.split(',')[1]), ['itch', 'itch']);
  c = pf.csv(db, A, Object.assign({ store: 'steam' }, marchQ));
  assert.deepStrictEqual(rows(c).slice(1).map((l) => l.split(',')[1]), ['steam', 'steam', 'steam']);
  assert.strictEqual(pf.csvHref({ game: 'all', period: 'all', store: 'epic' }), '/studio/finance.csv?game=all&period=all&store=epic');
  assert.strictEqual(pf.csvHref({ game: 'all', period: 'all', store: 'all' }), '/studio/finance.csv?game=all&period=all');
});

test('studio isolation: another studio\'s store rows, products and names never count', () => {
  const wide = (store) => ({ from: '2000-01-01', to: '2100-12-31', apps: null, store });
  assert.strictEqual(fin.totals(db, A, wide('all')).net4, 1370000);
  assert.strictEqual(fin.totals(db, B, wide('all')).net4, 9990000 + 8880000);
  assert.strictEqual(fin.totals(db, I, wide('all')).net4, 70000);
  assert.ok(!JSON.stringify(fin.byProduct(db, A, wide('all'))).includes('B secret'));
  assert.ok(!JSON.stringify(fin.rows(db, A, wide('all'))).includes('B secret'));
  assert.deepStrictEqual(fin.skipped(db, B, wide('all')), []);
  // B's game (with a product list) isn't A's
  const f = fin.filterFor(db, A, { game: String(gameB.id), store: 'all', period: 'all' });
  assert.deepStrictEqual([f.game, f.prods], ['all', null]);
  assert.ok(!/B secret|999\.00|888\.00/.test(page(A, { period: 'all' })));
  assert.ok(!/Moth|Space Game/.test(page(B, { period: 'all' })));
  assert.ok(!pf.csv(db, A, { period: 'all' }).body.includes('B secret'));
});

test('info: each store\'s data and connection, for a studio with itch.io data only', () => {
  assert.deepStrictEqual(fin.info(db, I), { connected: false, lastOk: null, refilling: false, hasData: false });   // Steam's, as before
  let i = fin.info(db, I, { stores: true });
  assert.deepStrictEqual([i.withData, i.anyData, i.hasData], [['itch'], true, false]);
  assert.deepStrictEqual(i.stores, { steam: { connected: false, hasData: false }, itch: { connected: false, hasData: true, lastOk: null }, epic: { connected: false, hasData: false } });
  stores.setKey(db, secret, I, 'itch', 'itchkey-abcd1234');
  db.prepare("UPDATE store_keys SET last_ok_at = '2026-04-02T06:00:00Z' WHERE studio_id = ?").run(I);
  i = fin.info(db, I, { stores: true });
  assert.deepStrictEqual(i.stores.itch, { connected: true, hasData: true, lastOk: '2026-04-02T06:00:00Z' });
  assert.ok(!JSON.stringify(i).includes('abcd1234'), 'never the key');
  assert.deepStrictEqual(fin.info(db, A, { stores: true }).withData, ['steam', 'itch', 'epic']);
  assert.deepStrictEqual(fin.info(db, B, { stores: true }).withData, ['itch', 'epic']);
  assert.deepStrictEqual(fin.info(db, S, { stores: true }).withData, ['steam']);
});

/* ---------- the page ---------- */

const noInlineScript = (b) => (b.match(/<script/g) || []).length === (b.match(/<script src="\/assets\/[^"]+"><\/script>/g) || []).length;

test('the page for every store: store select with the stores that have data, Stores section, each store\'s cut', () => {
  const b = page(A, marchQ);
  assert.ok(noInlineScript(b) && !/ on[a-z]+="/.test(b), 'no scripts');
  assert.match(b, /<form class="panel fbar" method="get" action="\/studio\/finance"/);
  assert.match(b, /<select class="input" name="store"><option value="all" selected>All stores<\/option><option value="steam">Steam<\/option><option value="itch">itch\.io<\/option><option value="epic">Epic Games Store<\/option><\/select>/);
  assert.match(b, /Your Steam, itch\.io and Epic Games Store sales as each store reports them, in US dollars/);
  assert.match(b, /· All stores/);
  for (const v of ['$177.00', '$16.00', '$24.00', '$137.00']) assert.ok(b.includes(v), v);   // gross, refunds, tax, net
  assert.ok(b.includes('The stores&#39; cut (estimate)') || b.includes('The stores\' cut (estimate)'), 'the stores\' cut tile');
  assert.ok(b.includes('$26.70') && b.includes('$110.30'), 'cut and payout: Steam 30%, itch.io 10%, Epic 0%');
  assert.match(b, /<h2>Stores<\/h2>/);
  assert.ok(b.includes('Epic Games Store · Moth Game') && b.includes('itch.io · Moth Soundtrack'));
  assert.match(b, /Key activations/);
  assert.match(b, /Spring Sale/);
  assert.match(b, /Left out:/);
  assert.match(b, /Epic Games Store sales come from the reports you import/);
  assert.match(b, /href="\/studio\/finance\.csv\?game=all&amp;period=custom&amp;from=2026-03-01&amp;to=2026-03-31"/);
  // One store picked
  const e = page(A, Object.assign({ store: 'epic' }, marchQ));
  assert.match(e, /<option value="epic" selected>Epic Games Store<\/option>/);
  assert.match(e, /Your Epic Games Store sales as Epic Games Store reports them/);
  assert.ok(e.includes('$44.00') && !e.includes('$137.00'));
  assert.ok(!/<h2>Stores<\/h2>|Key activations|<h2>Sale events<\/h2>/.test(e), 'no Steam-only parts');
  assert.match(e, /Epic Games Store&#39;s cut \(estimate\)|Epic Games Store's cut \(estimate\)/);
  assert.match(e, /store=epic/);
  // Nothing in the period, for one store
  const none = page(A, { store: 'epic', period: 'custom', from: '2020-01-01', to: '2020-01-31' });
  assert.match(none, /No Epic Games Store sales in this period/);
  assert.match(none, /period=all&amp;store=epic/);
});

test('the page for a studio without Steam, and for one with itch.io only', () => {
  const b = page(B, { period: 'all' });
  assert.ok(!b.includes('Connect Steam to see'), 'not the empty state');
  assert.match(b, /<select class="input" name="store"><option value="all" selected>All stores<\/option><option value="itch">itch\.io<\/option><option value="epic">Epic Games Store<\/option><\/select>/);
  assert.ok(!b.includes('<option value="steam"'), 'only stores with data');
  assert.ok(!/Steam isn.t connected|Last Steam sync|Key activations|Sale events/.test(b));
  assert.ok(b.includes('$1,887.00'));
  assert.ok(noInlineScript(b));
  const i = page(I, {});
  assert.ok(!i.includes('name="store"'), 'one store: no select');
  assert.match(i, /Your itch\.io sales as itch\.io reports them/);
  assert.ok(i.includes('$7.00') && i.includes('Lonely Itch Game'));
  assert.match(i, /itch\.io&#39;s cut \(estimate\)|itch\.io's cut \(estimate\)/);
  assert.ok(i.includes('$0.70'), 'itch.io\'s default 10%');
  assert.match(i, /Last itch\.io sync/);
  assert.ok(!/Steam isn.t connected|Connect Steam/.test(i));
  // A studio with nothing at all still gets the Steam empty state
  const none = studios.addStudio(db, 'Nothing', 'hi@nothing.example');
  assert.match(page(none, {}), /Connect Steam to see your finances/);
  assert.strictEqual(pf.csv(db, none, {}).body.replace(/^﻿/, '').trim().split('\r\n').length, 1);
});

test('an unknown store value falls back to all stores without throwing', () => {
  for (const store of ['bogus', '<script>x', '', ['itch'], { a: 1 }, 'STEAM']) {
    const f = fin.filterFor(db, A, { store, period: 'all' }, 'all');
    assert.strictEqual(f.store, 'all', String(store));
    const b = page(A, { store, period: 'all' });
    assert.match(b, /<option value="all" selected>All stores<\/option>/);
    assert.ok(!b.includes('<script>x'));
    assert.ok(pf.csv(db, A, { store, period: 'all' }).filename.startsWith('dioba-sales-'));
  }
  assert.strictEqual(fin.filterFor(db, A, { store: 'bogus' }).store, 'steam', 'the data layer\'s default is Steam');
  assert.deepStrictEqual(sums(fin.totals(db, A, march('bogus'))), sums(fin.totals(db, A, march('steam'))));
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e.stack || e).toString().split('\n').slice(0, 6).join('\n     ')); }
  }
  db.close();
  console.log('app finance stores tests: ' + (tests.length - failed) + ' of ' + tests.length + ' passed');
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* Windows keeps open database files locked */ }
  process.exit(failed ? 1 : 0);
})();
