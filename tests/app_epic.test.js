// Tests for importing Epic Games Store sales reports (app/lib/epic.js) and the demo's sample itch.io / Epic sales.
// Epic doesn't document its report's columns, so these are made-up reports with different spellings.
// Run: node tests/app_epic.test.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { open } = require('../app/lib/db');
const studios = require('../app/lib/studios');
const epic = require('../app/lib/epic');
const demo = require('../app/lib/demo');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-epic-'));
const db = open(path.join(tmp, 'epic.db'));
const A = studios.addStudio(db, 'Moth Games', 'lead@moth.example');
const B = studios.addStudio(db, 'Other Studio', 'boss@other.example');
const tests = [];
const test = (n, fn) => tests.push([n, fn]);
const csv = (lines) => Buffer.from(lines.join('\r\n') + '\r\n', 'utf8');
const epicRows = (studio) => db.prepare("SELECT * FROM store_sales WHERE studio_id = ? AND store = 'epic' ORDER BY date, product_id, country").all(studio);

/* ---------- Guessing columns ---------- */

test('header aliases: many spellings are recognised, the specific ones first', () => {
  assert.deepStrictEqual(epic.guessColumns(['Date', 'Product', 'Offer ID', 'Country', 'Platform', 'Units Sold', 'Refunded Units', 'Gross Revenue', 'Refund Amount', 'Tax', 'Net Revenue', 'Currency']),
    { date: 0, product: 1, productId: 2, country: 3, platform: 4, units: 5, refundUnits: 6, gross: 7, refunds: 8, tax: 9, net: 10, currency: 11 });
  const g = epic.guessColumns(['Day', 'Title', 'Sales', 'Refunds', 'Revenue', 'VAT']);
  assert.deepStrictEqual([g.date, g.product, g.units, g.refundUnits, g.gross, g.tax, g.net], [0, 1, 2, 3, 4, 5, null]);
  const h = epic.guessColumns(['sale_date', 'offer_name', 'country_code', 'net_units', 'developer_revenue']);
  assert.deepStrictEqual([h.date, h.product, h.country, h.units, h.net, h.gross], [0, 1, 2, 3, 4, null]);
});

test('a column named USD wins over one without, and then the currency column is not used', () => {
  const g = epic.guessColumns(['Date', 'Offer Name', 'Currency', 'Gross Revenue', 'Gross Revenue (USD)', 'Net Revenue', 'Net Revenue (USD)']);
  assert.deepStrictEqual([g.gross, g.net, g.currency], [4, 6, null]);
  const p = epic.preview(csv(['Date,Offer Name,Currency,Gross Revenue,Gross Revenue (USD),Net Revenue,Net Revenue (USD)',
    '2026-08-01,Moth Tale,EUR,"9,00",10.00,"8,10",9.00']), 'r.csv');
  assert.strictEqual(p.rows[0].currency, 'USD');
  assert.deepStrictEqual([p.rows[0].gross4, p.rows[0].net4], [100000, 90000]);
});

/* ---------- Preview ---------- */

test('gross + refunds + tax only: net = gross - refunds - tax, M/D/YYYY dates, $1,234.56 amounts, junk rows skipped', () => {
  const p = epic.preview(csv(['Epic Games Store - Sales Report', 'Generated 12/01/2026', '',
    'Sale Date,Offer Name,Offer ID,Country,Units Sold,Refunded Units,Gross Revenue (USD),Refund Amount (USD),Tax (USD)',
    '8/1/2026,Moth Tale,offer-1,DE,100,2,"$1,234.56",$24.69,$190.11',
    '8/13/2026,Moth Tale,offer-1,US,5,0,$99.95,$0.00,$4.00',
    '8/13/2026,Moth Tale OST,offer-2,us,1,0,$7.99,,',
    'Total,,,,106,2,"$1,342.50",$24.69,$194.11',
    'n/a,Moth Tale,offer-1,FR,1,0,$1.00,,']), 'epic.csv');
  assert.strictEqual(p.rows.length, 3);
  assert.strictEqual(p.skipped, 2);
  assert.ok(p.warnings.some((w) => /2 rows were left out/.test(w)));
  const r = p.rows[0];
  assert.deepStrictEqual([r.date, r.product_id, r.product_name, r.country, r.currency, r.gross_units, r.returned_units, r.net_units],
    ['2026-08-01', 'offer-1', 'Moth Tale', 'DE', 'USD', 100, 2, 98]);
  assert.deepStrictEqual([r.gross4, r.returns4, r.tax4, r.net4], [12345600, 246900, 1901100, 12345600 - 246900 - 1901100]);
  assert.strictEqual(p.rows[2].country, 'US');
  assert.deepStrictEqual([p.first, p.last], ['2026-08-01', '2026-08-13']);
  assert.deepStrictEqual(p.products.map((x) => [x.id, x.units]), [['offer-1', 103], ['offer-2', 1]]);
  assert.deepStrictEqual(p.totals, { gross4: 13425000, returns4: 246900, tax4: 1941100, net4: 13425000 - 246900 - 1941100, units: 104 });
});

test('net only: gross = net; no product column means "Epic"; no currency means USD with a warning', () => {
  const p = epic.preview(csv(['Date,Net Revenue', '2026-09-01,10.50', '2026-09-02,-1.25']), 'n.csv');
  assert.deepStrictEqual(p.rows.map((r) => [r.product_id, r.product_name, r.currency, r.gross4, r.net4, r.tax4]),
    [['Epic', 'Epic', 'USD', 105000, 105000, 0], ['Epic', 'Epic', 'USD', -12500, -12500, 0]]);
  assert.ok(p.warnings.some((w) => /one product, "Epic"/.test(w)));
  assert.ok(p.warnings.some((w) => /taken as US dollars/.test(w)));
});

test('BOM, semicolons, D.M.YYYY dates and 1.234,56 amounts in a non-USD currency column', () => {
  const buf = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), csv(['Datum;Produkt;Land;Einheiten;Umsatz;Währung',
    '31.07.2026;Motte;DE;3;1.234,56;EUR', '01.08.2026;Motte;AT;1;12,50;€'])]);
  const p = epic.preview(buf, 'de.csv', { date: 0, product: 1, country: 2, units: 3, gross: 4, currency: 5 });
  assert.strictEqual(p.header[0], 'Datum');
  assert.deepStrictEqual(p.rows.map((r) => [r.date, r.currency, r.gross4, r.net4, r.gross_units]),
    [['2026-07-31', 'EUR', 12345600, 12345600, 3], ['2026-08-01', 'EUR', 125000, 125000, 1]]);
  assert.deepStrictEqual(p.currencies, ['EUR']);
});

test('a currency in the amount column\'s name is used, and several currencies get a warning', () => {
  let p = epic.preview(csv(['Date,Product,Revenue (EUR)', '2026-08-01,Moth,5.00']), 'e.csv');
  assert.strictEqual(p.rows[0].currency, 'EUR');
  assert.ok(!p.warnings.some((w) => /US dollars/.test(w)));
  p = epic.preview(csv(['Date,Product,Gross Revenue,Currency', '2026-08-01,Moth,5.00,USD', '2026-08-01,Moth,4.00,GBP']), 'm.csv');
  assert.deepStrictEqual(p.currencies, ['GBP', 'USD']);
  assert.ok(p.warnings.some((w) => /2 currencies \(GBP, USD\)/.test(w)));
});

test('a monthly YYYY-MM report is dated the 1st, with a warning', () => {
  const p = epic.preview(csv(['Month,Product,Units,Gross Revenue (USD)', '2026-07,Moth,40,400.00', '2026-08,Moth,30,300.00']), 'month.csv');
  assert.deepStrictEqual(p.rows.map((r) => r.date), ['2026-07-01', '2026-08-01']);
  assert.strictEqual(p.monthly, true);
  assert.ok(p.warnings.some((w) => /by month/.test(w)));
});

test('dates: YYYY-MM-DD, M/D/YYYY, D.M.YYYY, day first when it must be, month names; impossible dates are null', () => {
  assert.deepStrictEqual(epic.dayOf('2026-08-31'), { date: '2026-08-31', monthly: false });
  assert.strictEqual(epic.dayOf('2026-08-31T00:00:00Z').date, '2026-08-31');
  assert.strictEqual(epic.dayOf('8/3/2026').date, '2026-08-03');
  assert.strictEqual(epic.dayOf('8/3/2026', 'dmy').date, '2026-03-08');
  assert.strictEqual(epic.dayOf('13/3/2026').date, '2026-03-13');
  assert.strictEqual(epic.dayOf('8.3.2026').date, '2026-03-08');
  assert.strictEqual(epic.dayOf('Aug 3, 2026').date, '2026-08-03');
  assert.deepStrictEqual(epic.dayOf('Aug 2026'), { date: '2026-08-01', monthly: true });
  assert.strictEqual(epic.dayOf('2026-02-30'), null);
  assert.strictEqual(epic.dayOf('Total'), null);
});

test('missing required columns: a clear message listing the headers found', () => {
  assert.throws(() => epic.preview(csv(['Offer Name,Country,Units Sold', 'Moth,DE,3']), 'bad.csv'), (e) => {
    assert.match(e.message, /couldn't find the date and an amount \(net or gross revenue\) column in "bad.csv"/);
    assert.match(e.message, /"Offer Name", "Country", "Units Sold"/);
    assert.deepStrictEqual(e.header, ['Offer Name', 'Country', 'Units Sold']);
    return true;
  });
  assert.throws(() => epic.preview(csv(['Date,Offer Name', '2026-08-01,Moth']), 'x.csv'), /an amount \(net or gross revenue\) column/);
});

test('the studio\'s corrected columns are checked', () => {
  const buf = csv(['When,What,Money', '2026-08-01,Moth,5.00']);
  assert.throws(() => epic.preview(buf, 'x.csv'), /couldn't find the date column/);
  const p = epic.preview(buf, 'x.csv', { date: '0', product: '1', net: '2', country: '' });
  assert.deepStrictEqual([p.rows[0].net4, p.rows[0].product_name, p.cols.country], [50000, 'Moth', null]);
  assert.throws(() => epic.preview(buf, 'x.csv', { date: 0, net: 7 }), /Pick a column from the file for "Net revenue"/);
  assert.throws(() => epic.preview(buf, 'x.csv', { date: 0, net: -1 }), /Pick a column/);
  assert.throws(() => epic.preview(buf, 'x.csv', { date: 0, net: 'abc' }), /Pick a column/);
  assert.throws(() => epic.preview(buf, 'x.csv', { date: 0, net: 0 }), /can't be both date and net revenue/);
  assert.throws(() => epic.preview(buf, 'x.csv', { date: 1, net: 2 }), /No rows could be read/);
});

/* ---------- Drafts, confirming, replacing, removing ---------- */

const AUG = csv(['Date,Offer Name,Offer ID,Country,Units Sold,Gross Revenue (USD),Tax (USD)',
  '2026-08-01,Moth Tale,offer-1,DE,2,39.98,6.38', '2026-08-02,Moth Tale,offer-1,US,1,19.99,0.80', '2026-08-03,Moth Tale,offer-1,FR,1,19.99,3.33']);

test('drafts: 5 MB at most, not a CSV refused, studio-scoped, older than a day cleaned', () => {
  assert.throws(() => epic.createDraft(db, A, 'big.csv', Buffer.alloc(5 * 1024 * 1024 + 1, 0x41)), /larger than 5 MB/);
  assert.throws(() => epic.createDraft(db, A, 'empty.csv', Buffer.alloc(0)), /Choose the CSV file/);
  assert.throws(() => epic.createDraft(db, A, 'x.txt', Buffer.from('just one line')), /doesn't look like a CSV/);
  epic.createDraft(db, A, 'old.csv', AUG, Date.now() - 2 * 86400e3);
  const id = epic.createDraft(db, A, '../../aug.csv', AUG);
  assert.deepStrictEqual(db.prepare('SELECT file_name FROM store_drafts').all().map((r) => r.file_name), ['....aug.csv'], 'the day-old draft was cleaned');
  const d = epic.getDraft(db, A, id);
  assert.strictEqual(d.file_name, '....aug.csv');
  assert.strictEqual(d.store, 'epic');
  assert.strictEqual(epic.getDraft(db, B, id), null);
});

test('confirm stores exact integers; another studio\'s draft is refused', () => {
  const id = epic.createDraft(db, A, 'aug.csv', AUG);
  assert.throws(() => epic.confirm(db, B, id, null, 'boss@other.example'), /isn't here any more/);
  assert.throws(() => epic.confirm(db, B, { id, studio_id: B }, null, 'x'), /isn't here any more/);
  const r = epic.confirm(db, A, epic.getDraft(db, A, id), null, 'lead@moth.example');
  assert.deepStrictEqual([r.rows, r.first, r.last, r.replaced], [3, '2026-08-01', '2026-08-03', 0]);
  assert.strictEqual(r.net4, 399800 - 63800 + 199900 - 8000 + 199900 - 33300);
  const rows = epicRows(A);
  assert.deepStrictEqual(rows.map((x) => [x.date, x.gross4, x.tax4, x.net4, x.gross_units, x.import_id]),
    [['2026-08-01', 399800, 63800, 336000, 2, r.id], ['2026-08-02', 199900, 8000, 191900, 1, r.id], ['2026-08-03', 199900, 33300, 166600, 1, r.id]]);
  rows.forEach((x) => assert.ok(Number.isInteger(x.net4) && typeof x.net4 === 'number'));
  assert.strictEqual(epic.getDraft(db, A, id), null, 'the draft is deleted');
  const list = epic.listImports(db, A);
  assert.deepStrictEqual(list.map((i) => [i.file_name, i.who, i.rows_used, i.first_date, i.last_date, i.net4]),
    [['aug.csv', 'lead@moth.example', 3, '2026-08-01', '2026-08-03', r.net4]]);
  assert.deepStrictEqual(epic.listImports(db, B), []);
});

test('re-importing an overlapping date range replaces those dates instead of counting them twice', () => {
  const first = epic.listImports(db, A)[0];
  // Aug 2-4 for offer-1 (corrected numbers), plus another product on Aug 2 that wasn't there
  const id = epic.createDraft(db, A, 'aug2.csv', csv(['Date,Offer Name,Offer ID,Country,Units Sold,Gross Revenue (USD),Tax (USD)',
    '2026-08-02,Moth Tale,offer-1,US,2,39.98,1.60', '2026-08-04,Moth Tale,offer-1,US,1,19.99,0.80', '2026-08-02,Moth OST,offer-2,US,1,7.99,0.32']));
  const r = epic.confirm(db, A, id, null, 'lead@moth.example');
  assert.strictEqual(r.replaced, 2);                       // offer-1 on Aug 2 and 3
  const rows = epicRows(A);
  assert.deepStrictEqual(rows.map((x) => [x.date, x.product_id, x.gross4]),
    [['2026-08-01', 'offer-1', 399800], ['2026-08-02', 'offer-1', 399800], ['2026-08-02', 'offer-2', 79900], ['2026-08-04', 'offer-1', 199900]]);
  const list = epic.listImports(db, A);
  assert.strictEqual(list.length, 2);
  const old = list.find((i) => i.id === first.id);
  assert.deepStrictEqual([old.rows_used, old.first_date, old.last_date], [1, '2026-08-01', '2026-08-01']);
  // Importing the same file again replaces it whole: the earlier import with nothing left leaves the list
  const again = epic.confirm(db, A, epic.createDraft(db, A, 'aug2.csv', csv(['Date,Offer Name,Offer ID,Country,Units Sold,Gross Revenue (USD),Tax (USD)',
    '2026-08-02,Moth Tale,offer-1,US,2,39.98,1.60', '2026-08-04,Moth Tale,offer-1,US,1,19.99,0.80', '2026-08-02,Moth OST,offer-2,US,1,7.99,0.32'])), null, 'x');
  assert.strictEqual(again.replaced, 3);
  assert.strictEqual(epicRows(A).length, 4);
  assert.deepStrictEqual(epic.listImports(db, A).map((i) => i.id).sort(), [first.id, again.id].sort());
});

test('a monthly report replaces the whole months it covers', () => {
  const r = epic.confirm(db, A, epic.createDraft(db, A, 'm.csv', csv(['Month,Offer Name,Offer ID,Gross Revenue (USD)', '2026-08,Moth Tale,offer-1,100.00'])), null, 'x');
  assert.deepStrictEqual([r.first, r.last, r.replaced], ['2026-08-01', '2026-08-31', 3]);
  assert.deepStrictEqual(epicRows(A).map((x) => [x.date, x.product_id, x.gross4]), [['2026-08-01', 'offer-1', 1000000], ['2026-08-02', 'offer-2', 79900]]);
});

test('removeImport deletes its rows; another studio\'s import id is refused', () => {
  const ids = epic.listImports(db, A).map((i) => i.id);
  const target = ids[0];
  assert.throws(() => epic.removeImport(db, B, target), /isn't in this studio/);
  assert.throws(() => epic.removeImport(db, A, 99999), /isn't in this studio/);
  const before = epicRows(A).length;
  const n = db.prepare('SELECT COUNT(*) AS n FROM store_sales WHERE import_id = ?').get(target).n;
  assert.ok(n > 0);
  epic.removeImport(db, A, target);
  assert.strictEqual(epicRows(A).length, before - n);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM store_sales WHERE import_id = ?').get(target).n, 0);
  for (const id of ids.slice(1)) epic.removeImport(db, A, id);
  assert.deepStrictEqual(epicRows(A), []);
  assert.deepStrictEqual(epic.listImports(db, A), []);
});

/* ---------- Demo ---------- */

test('a new demo has sample itch.io and Epic sales in its Steam months, with sensible totals', () => {
  const id = demo.create(db, Date.parse('2026-12-11T10:00:00Z'));
  const steam = Object.fromEntries(db.prepare('SELECT substr(date, 1, 7) AS m, SUM(net_usd4) AS n FROM sales WHERE studio_id = ? GROUP BY m').all(id).map((r) => [r.m, r.n]));
  const months = Object.keys(steam).sort();
  assert.strictEqual(months.length, 6);
  const by = (store) => Object.fromEntries(db.prepare('SELECT substr(date, 1, 7) AS m, SUM(net4) AS n FROM store_sales WHERE studio_id = ? AND store = ? GROUP BY m')
    .all(id, store).map((r) => [r.m, r.n]));
  const itch = by('itch'), ep = by('epic');
  assert.deepStrictEqual(Object.keys(itch).sort(), months);
  assert.deepStrictEqual(Object.keys(ep).sort(), months);
  for (const m of months) {
    assert.ok(itch[m] > 0 && itch[m] / steam[m] > 0.02 && itch[m] / steam[m] < 0.12, m + ' itch ' + itch[m] + ' vs steam ' + steam[m]);
    assert.ok(ep[m] / steam[m] > 0.06 && ep[m] / steam[m] < 0.25, m + ' epic ' + ep[m] + ' vs steam ' + steam[m]);
    assert.ok(itch[m] < ep[m], m + ': itch.io smaller than Epic');
  }
  const rows = db.prepare('SELECT * FROM store_sales WHERE studio_id = ?').all(id);
  for (const r of rows) {
    assert.strictEqual(r.net4, r.gross4 - r.returns4 - r.tax4);
    assert.strictEqual(r.net_units, r.gross_units - r.returned_units);
    assert.strictEqual(r.currency, 'USD');
    if (r.store === 'itch') { assert.strictEqual(r.country, ''); assert.strictEqual(r.import_id, null); }
    else { assert.match(r.country, /^[A-Z]{2}$/); assert.ok(r.import_id); }
  }
  assert.strictEqual(new Set(rows.filter((r) => r.store === 'epic').map((r) => r.product_id)).size, 2);
  assert.ok(rows.some((r) => r.returns4 > 0));
  const imp = epic.listImports(db, id);
  assert.strictEqual(imp.length, 1);
  assert.strictEqual(imp[0].rows_used, rows.filter((r) => r.store === 'epic').length);
  // The itch.io baseline (lifetime before connecting) plus the synced days = the latest snapshot
  const snaps = db.prepare('SELECT * FROM itch_snapshots WHERE studio_id = ? ORDER BY taken_on').all(id);
  assert.strictEqual(snaps.length, 2);
  assert.ok(snaps[0].taken_on < months[0] + '-01');
  const itchCents = rows.filter((r) => r.store === 'itch').reduce((a, r) => a + r.net4, 0) / 100;
  assert.strictEqual(JSON.parse(snaps[1].earnings).USD - JSON.parse(snaps[0].earnings).USD, itchCents);
  // Everything goes with the demo
  assert.strictEqual(demo.cleanup(db, Date.now() + 48 * 3600e3), 1);
  for (const t of ['store_sales', 'store_imports', 'itch_snapshots']) assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM ' + t + ' WHERE studio_id = ?').get(id).n, 0);
});

(async () => {
  let failed = 0;
  for (const [n, fn] of tests) {
    try { await fn(); console.log('ok   ' + n); } catch (e) { failed++; console.log('FAIL ' + n + '\n     ' + (e.stack || e).toString().split('\n').slice(0, 6).join('\n     ')); }
  }
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('app epic tests: ' + (tests.length - failed) + ' of ' + tests.length + ' passed');
  process.exit(failed ? 1 : 0);
})();
