// Tests for Dioba Sync's pure logic, with a fake Steam API. Run: node tests/sync.test.js
const assert = require('assert');
const L = require('../sync/src/Logic.js');
const E = require('../calculator/engine.js');

let passed = 0;
function test(name, fn) { fn(); passed++; }

/* ---------- A fake Steam partner API ---------- */
// Data shaped like Steam's documented responses: {response: {...}}, highwatermarks as strings
function fakeSteam(days, changed) {
  const calls = [];
  const fetchJson = (url) => {
    calls.push(url);
    assert.ok(url.startsWith('https://partner.steam-api.com/IPartnerFinancialsService/'), 'only Steam is called');
    const q = Object.fromEntries(new URL(url).searchParams);
    assert.strictEqual(q.key, 'TESTKEY');
    if (url.includes('GetChangedDatesForPartner')) {
      const c = changed[q.highwatermark] || { dates: [], next: q.highwatermark };
      return { response: { dates: c.dates, result_highwatermark: c.next } };
    }
    // GetDetailedSales: two records per page, ids increase
    const all = days[q.date] || [];
    const after = Number(q.highwatermark_id);
    const page = all.filter(r => r.id > after).slice(0, 2);
    const max = page.length ? String(page[page.length - 1].id) : q.highwatermark_id;
    return { response: {
      results: page.map(r => r.rec),
      app_info: [{ appid: 480, app_name: 'Space Game' }],
      package_info: [{ packageid: 1001, package_name: 'Space Game Standard' }],
      max_id: max
    } };
  };
  return { fetchJson, calls };
}

function rec(appid, net, extra) {
  return Object.assign({ partnerid: 1, line_item_type: 'Package', packageid: 1001, primary_appid: appid, package_sale_type: 'Steam',
    country_code: 'DE', platform: 'Windows', currency: 'EUR', net_units_sold: 1, gross_sales_usd: String(net + 2),
    gross_returns_usd: '-1.0000', net_tax_usd: '1.0000', net_sales_usd: net.toFixed(4) }, extra || {});
}

test('dates are normalised and grouped by month', () => {
  assert.strictEqual(L.DS_normDate('2025/04/28'), '2025-04-28');
  assert.strictEqual(L.DS_normDate('20250428'), '2025-04-28');
  assert.strictEqual(L.DS_monthOf('2025-04-28'), '2025-04');
  assert.deepStrictEqual(L.DS_monthRange('2025-11', '2026-02'), ['2025-11', '2025-12', '2026-01', '2026-02']);
  assert.throws(() => L.DS_normDate('28.04.2025'));
});

test('changed dates and highwatermark come back from Steam', () => {
  const s = fakeSteam({}, { '0': { dates: ['2025/04/28', '2025/05/04'], next: '1841518117865' } });
  const r = L.DS_getChangedDates(s.fetchJson, 'TESTKEY', '0');
  assert.deepStrictEqual(r, { dates: ['2025/04/28', '2025/05/04'], highwatermark: '1841518117865' });
});

test('detailed sales follow Steam paging until max_id stops moving', () => {
  const day = [1, 2, 3, 4, 5].map(i => ({ id: i * 10, rec: rec(480, i) }));
  const s = fakeSteam({ '2025/04/28': day }, {});
  const r = L.DS_getSalesForDate(s.fetchJson, 'TESTKEY', '2025/04/28');
  assert.strictEqual(r.results.length, 5);
  // pages: 0 -> 20 -> 40 -> 50 -> 50 (stop)
  const ids = s.calls.map(u => new URL(u).searchParams.get('highwatermark_id'));
  assert.deepStrictEqual(ids, ['0', '20', '40', '50']);
  assert.strictEqual(r.apps['480'], 'Space Game');
});

test('a date with no sales makes one call and returns nothing', () => {
  const s = fakeSteam({}, {});
  const r = L.DS_getSalesForDate(s.fetchJson, 'TESTKEY', '2025/04/29');
  assert.strictEqual(r.results.length, 0);
  assert.strictEqual(s.calls.length, 1);
});

test('sales records become rows with the right app and amounts', () => {
  const s = fakeSteam({ '2025/04/28': [{ id: 1, rec: rec(480, 12.5) }, { id: 2, rec: { line_item_type: 'MicroTxn', appid: 480, net_units_sold: 3, net_sales_usd: '4.5000', gross_sales_usd: '5', gross_returns_usd: '0', net_tax_usd: '0.5', currency: 'USD', country_code: 'US' } }] }, {});
  const rows = L.DS_saleRows(L.DS_getSalesForDate(s.fetchJson, 'TESTKEY', '2025/04/28'));
  assert.strictEqual(rows.length, 2);
  assert.deepStrictEqual(rows[0].slice(0, 7), ['2025-04-28', '2025-04', 'Package', '480', 'Space Game', '1001', 'Space Game Standard']);
  assert.strictEqual(rows[0][14], 12.5);
  assert.strictEqual(rows[1][2], 'MicroTxn');
  assert.strictEqual(rows[1][5], '');
  assert.strictEqual(rows[1][14], 4.5);
});

test('a restated date replaces its rows instead of adding them twice', () => {
  const first = [['2025-04-28', '2025-04', 'Package', '480', '', '', '', '', '', '', 1, 0, 0, 0, 10],
                 ['2025-04-29', '2025-04', 'Package', '480', '', '', '', '', '', '', 1, 0, 0, 0, 20]];
  const restated = [['2025-04-28', '2025-04', 'Package', '480', '', '', '', '', '', '', 1, 0, 0, 0, 8]];
  const out = L.DS_replaceDates(first, restated, ['2025/04/28']);
  assert.strictEqual(out.length, 2);
  assert.deepStrictEqual(out.map(r => r[14]), [8, 20]);
});

test('monthly Steam totals respect the game filter', () => {
  const raw = [['2025-04-28', '2025-04', '', '480', '', '', '', '', '', '', 0, 0, 0, 0, 10.10],
               ['2025-04-30', '2025-04', '', '480', '', '', '', '', '', '', 0, 0, 0, 0, 5.05],
               ['2025-04-30', '2025-04', '', '999', '', '', '', '', '', '', 0, 0, 0, 0, 100],
               ['2025-05-01', '2025-05', '', '480', '', '', '', '', '', '', 0, 0, 0, 0, 1]];
  assert.deepStrictEqual(L.DS_steamByMonth(raw, null), { '2025-04': 115.15, '2025-05': 1 });
  assert.deepStrictEqual(L.DS_steamByMonth(raw, L.DS_appFilter('480')), { '2025-04': 15.15, '2025-05': 1 });
});

test('revenue rows: Steam cut, exchange rate, other stores, override, and typed values are kept', () => {
  const steam = { '2026-01': 1000, '2026-03': 500 };
  const other = { '2026-02': 50 };
  const prev = [['2026-03', 0, 25, 0, 0.9, 0, 0, '', 0], ['2026-01', 0, '', 0, '', 0, 0, '777', 0]];
  const rows = L.DS_revenueRows(steam, other, prev, { steamCut: 30, rate: 0.92 });
  assert.deepStrictEqual(rows.map(r => r[0]), ['2026-01', '2026-02', '2026-03']);
  // January: override wins
  assert.strictEqual(rows[0][8], 777);
  assert.strictEqual(rows[0][3], 700);            // 1000 less 30%
  // February: no Steam, only the other store
  assert.strictEqual(rows[1][8], 50);
  // March: typed 25% cut and 0.9 rate kept: 500 * 0.75 * 0.9
  assert.strictEqual(rows[2][2], 25);
  assert.strictEqual(rows[2][8], 337.5);
  // A start month drops earlier sales
  const late = L.DS_revenueRows(steam, other, [], { steamCut: 30, rate: 1, startMonth: '2026-02' });
  assert.deepStrictEqual(late.map(r => r[0]), ['2026-02', '2026-03']);
  assert.deepStrictEqual(L.DS_revenueRows({}, {}, [], { steamCut: 30, rate: 1 }), []);
});

test('typed amounts in either decimal style are read correctly', () => {
  assert.strictEqual(L.DS_parseAmount('1,234.56'), 1234.56);
  assert.strictEqual(L.DS_parseAmount('1.234,56'), 1234.56);
  assert.strictEqual(L.DS_parseAmount('€ 99'), 99);
  assert.strictEqual(L.DS_parseAmount('12,5'), 12.5);
  assert.strictEqual(L.DS_parseAmount('10,000'), 10000);
  assert.strictEqual(L.DS_parseAmount('(12.00)'), -12);
  assert.strictEqual(L.DS_parseAmount(''), 0);
});

test('team rows and the engine give the same payouts as the calculator example', () => {
  const ex = E.exampleInput();
  const teamRows = [
    ['Ana', 'Composer', 'ana@example.com', 10, 'From first euro', 5000, '', ''],
    ['Marko', 'Artist', '', '15', 'After recoupment', '', '', ''],
    ['Iva', 'Co-developer', '', 25, 'After recoupment', '', '', ''],
    ['Luka', 'Sound designer', '', 0, 'From first euro', '', 1500, 'Once, upfront'],
    ['', '', '', '', '', '', '', '']
  ];
  const team = L.DS_teamFromRows(teamRows);
  assert.strictEqual(team.length, 4);
  assert.strictEqual(team[1].starts, 'after');
  assert.strictEqual(team[3].flatWhen, 'once');
  const revenueRows = ex.revenue.map((v, i) => ['2026-0' + (i + 1), 0, 30, 0, 1, 0, 0, '', v]);
  const viaSheet = E.compute(L.DS_engineInput({ advance: '10,000', recoupFlat: false }, team, revenueRows));
  const direct = E.compute(ex);
  assert.deepStrictEqual(viaSheet.totals, direct.totals);
  assert.strictEqual(viaSheet.months[7].payouts[0].amount, 520);
});

test('payout rows keep Paid, Paid on and Method by month and name', () => {
  const team = L.DS_teamFromRows([['Ana', '', '', 10, 'From first euro', '', '', '']]);
  const r = E.compute({ advance: 0, team, revenue: [100, 200] });
  const prev = [['2026-01', 'Ana', 0, 0, 0, 0, true, '2026-02-03', 'Bank transfer']];
  const rows = L.DS_payoutRows(r, ['2026-01', '2026-02'], prev);
  assert.deepStrictEqual(rows[0], ['2026-01', 'Ana', 100, 10, 0, 10, true, '2026-02-03', 'Bank transfer']);
  assert.deepStrictEqual(rows[1].slice(5), [20, false, '', '']);
});

test('the statement shows the right figures and escapes names', () => {
  const r = E.compute(E.exampleInput());
  const months = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08'];
  const d = L.DS_statementData(r, months, 7, 0, { currency: '€', studio: 'Moth & Lamp <Games>' });
  assert.strictEqual(d.monthLabel, 'August 2026');
  assert.strictEqual(d.total, 520);
  assert.strictEqual(d.paidSoFar, 2220);
  assert.strictEqual(d.capLeft, 2780);
  const html = L.DS_statementHtml(d);
  assert.ok(html.includes('€520.00'));
  assert.ok(html.includes('€2,220.00'));
  assert.ok(html.includes('Moth &amp; Lamp &lt;Games&gt;'));
  assert.ok(!html.includes('<Games>'));
  // Marko in March is still waiting for recoupment
  const m = L.DS_statementData(r, months, 2, 1, { currency: '€' });
  assert.strictEqual(m.total, 0);
  assert.ok(L.DS_statementHtml(m).includes('Advance still to recoup'));
});

test('CSV parsing handles quotes, semicolons and day-first dates', () => {
  const csv = 'Date,Item,"Net, after fee"\n2026-01-15,"Game, Deluxe",10.50\n2026-01-20,Game,"1,000.00"\n2026-02-01,Game,5\n,blank,\n';
  const rows = L.DS_parseCsv(csv);
  assert.deepStrictEqual(rows[1], ['2026-01-15', 'Game, Deluxe', '10.50']);
  const t = L.DS_csvTotals(rows, { dateCol: 0, amountCol: 2, format: 'YMD', header: true });
  assert.deepStrictEqual(t.totals, { '2026-01': 1010.5, '2026-02': 5 });
  assert.strictEqual(t.skipped, 1);
  const eu = L.DS_parseCsv('Datum;Iznos\n31.01.2026;12,50\n01.02.2026;7,50\n');
  assert.deepStrictEqual(L.DS_csvTotals(eu, { dateCol: 0, amountCol: 1, format: 'DMY', header: true }).totals, { '2026-01': 12.5, '2026-02': 7.5 });
  assert.strictEqual(L.DS_csvMonth('08/31/2026', 'MDY'), '2026-08');
  assert.strictEqual(L.DS_csvMonth('31/08/2026', 'MDY'), '');
});

test('re-importing a store replaces its months; other stores stay', () => {
  let rows = L.DS_mergeImport([], 'itch.io', { '2026-01': 10, '2026-02': 5 }, 't1');
  rows = L.DS_mergeImport(rows, 'Epic', { '2026-01': 3 }, 't1');
  rows = L.DS_mergeImport(rows, 'itch.io', { '2026-01': 12 }, 't2');
  assert.deepStrictEqual(L.DS_otherByMonth(rows), { '2026-01': 15, '2026-02': 5 });
});

test('the sync queue stops when time runs out and keeps the rest', () => {
  const done = [];
  let budget = 2;
  const left = L.DS_drainQueue(['a', 'b', 'c'], d => done.push(d), () => budget-- > 0);
  assert.deepStrictEqual(done, ['a', 'b']);
  assert.deepStrictEqual(left, ['c']);
});

test('full sync run against the fake Steam: first run, then a restated date', () => {
  const days = {
    '2025/04/28': [{ id: 1, rec: rec(480, 10) }, { id: 2, rec: rec(480, 20) }, { id: 3, rec: rec(480, 30) }],
    '2025/05/04': [{ id: 1, rec: rec(480, 40) }]
  };
  const changed = { '0': { dates: ['2025/04/28', '2025/05/04'], next: '100' }, '100': { dates: ['2025/04/28'], next: '200' } };
  const s = fakeSteam(days, changed);
  // what the Apps Script sync does, minus the sheet
  function run(raw, hwm) {
    const c = L.DS_getChangedDates(s.fetchJson, 'TESTKEY', hwm);
    c.dates.forEach(d => { raw = L.DS_replaceDates(raw, L.DS_saleRows(L.DS_getSalesForDate(s.fetchJson, 'TESTKEY', d)), [d]); });
    return { raw, hwm: c.highwatermark };
  }
  let st = run([], '0');
  assert.deepStrictEqual(L.DS_steamByMonth(st.raw, null), { '2025-04': 60, '2025-05': 40 });
  assert.strictEqual(st.hwm, '100');
  days['2025/04/28'] = [{ id: 1, rec: rec(480, 10) }, { id: 2, rec: rec(480, 15) }];   // a refund settled late
  st = run(st.raw, st.hwm);
  assert.deepStrictEqual(L.DS_steamByMonth(st.raw, null), { '2025-04': 25, '2025-05': 40 });
  assert.strictEqual(st.hwm, '200');
  st = run(st.raw, st.hwm);   // nothing new
  assert.strictEqual(st.raw.length, 3);
});

test('the key is URL-encoded and never sent anywhere but Steam', () => {
  const u = L.DS_detailedSalesUrl('AB CD', '2025/04/28', '0');
  assert.ok(u.startsWith('https://partner.steam-api.com/'));
  assert.ok(u.includes('key=AB%20CD'));
  assert.ok(u.includes('date=2025%2F04%2F28'));
});

console.log('sync tests: all ' + passed + ' passed');
