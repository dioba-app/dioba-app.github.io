// Tests for importing a sales report into the free calculator (calculator/csv.js, run in the browser).
// Run: node tests/calculator_csv.test.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const CSV = require('../calculator/csv');

const tests = [];
const test = (n, fn) => tests.push([n, fn]);

function importText(text, change = {}) {
  const parsed = CSV.parse(CSV.decode(Buffer.from(text, 'utf8')));
  const g = CSV.guess(parsed);
  const o = Object.assign({ date_col: g.date_col, amount_col: g.amount_col, filter_col: null, filter_value: '', rate: 1, cut: 0 }, change);
  o.date_format = change.date_format || CSV.detectFormat(parsed.rows.map((r) => r[o.date_col]));
  return { parsed, guess: g, totals: CSV.totals(parsed, o) };
}

test('a Steam-style report: title lines skipped, net column found, summed per month', () => {
  const text = 'Steam sales report\nGenerated 2026-12-01\n\nDate,Product,Country,Units,Gross Revenue (USD),Net Revenue (USD)\n' +
    '2026-08-01,Moth Tale,DE,10,"1,000.00",850.50\n2026-08-15,Moth Tale,US,5,500.00,425.25\n2026-09-02,Moth Tale,FR,2,200.00,170.00\n,,,,,\nTotal,,,,,1445.75\n';
  const { parsed, totals } = importText(text);
  assert.strictEqual(parsed.header[5], 'Net Revenue (USD)');
  assert.deepStrictEqual(totals.months.map((m) => [m.month, m.cents]), [['2026-08', 127575], ['2026-09', 17000]]);
  assert.strictEqual(totals.skipped, 1);   // the Total line
});

test('itch.io-style: semicolons, day-first dates and decimal commas', () => {
  const text = 'Datum;Spiel;Betrag\n31.07.2026;Moth;12,50\n01.08.2026;Moth;1.234,56\n15.08.2026;Moth;-2,00\n';
  const { totals } = importText(text);
  assert.deepStrictEqual(totals.months.map((m) => [m.month, m.cents]), [['2026-07', 1250], ['2026-08', 123256]]);
});

test('month-first dates, a rate and the store cut', () => {
  const text = 'date,amount\n08/31/2026,100\n09/30/2026,200\n';
  const { totals } = importText(text, { rate: 0.9, cut: 30 });
  assert.deepStrictEqual(totals.months.map((m) => [m.month, m.cents]), [['2026-08', 6300], ['2026-09', 12600]]);
});

test("the calculator's own Download CSV can be imported back", () => {
  const text = 'Month,Revenue,Recouped,Available to split,Ana share,Ana flat pay,Ana total,Left for studio\n' +
    'Upfront,,,,0,500,500,-500\nJun 2026,1800,1800,0,0,0,0,0\nJul 2026,2600,1200,1400,140,0,140,1260\n';
  const { guess, totals } = importText(text);
  assert.strictEqual(guess.amount_col, 1);
  assert.deepStrictEqual(totals.months.map((m) => [m.month, m.cents]), [['2026-06', 180000], ['2026-07', 260000]]);
});

test('months become the calculator revenue: gaps are 0, across New Year', () => {
  assert.deepStrictEqual(CSV.toRevenue([{ month: '2026-11', cents: 150 }, { month: '2027-02', cents: 20000 }]),
    { startMonth: '2026-11', revenue: [1.5, 0, 0, 200] });
  assert.strictEqual(CSV.toRevenue([]), null);
});

test('files that are not reports give a clear message', () => {
  assert.throws(() => CSV.parse('just one line of text'), /doesn't look like a CSV/);
  assert.throws(() => CSV.parse('date,amount\n'), /no rows/);
});

test('the calculator page sends nothing anywhere: no network calls in its scripts', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'calculator', 'index.html'), 'utf8');
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'calculator', f), 'utf8');
  for (const src of [read('app.js'), read('csv.js'), read('engine.js')]) {
    assert.doesNotMatch(src, /fetch\(|XMLHttpRequest|sendBeacon|WebSocket|\.submit\(/);
  }
  assert.match(page, /<script src="csv\.js"><\/script>/);
  assert.match(page, /<script src="app\.js(\?v=\w+)?"><\/script>/);
  assert.doesNotMatch(page.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, ''), /<script>/);   // no inline code (CSP)
  assert.match(read('app.js'), /readAsArrayBuffer/);
});

test("the calculator's CSV export keeps typed names from running as spreadsheet formulas", () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'calculator', 'app.js'), 'utf8');
  const fn = src.match(/function csvCell\(c\) \{[\s\S]*?\n  \}/)[0];
  const csvCell = new Function(fn + '; return csvCell;')();
  assert.strictEqual(csvCell('=HYPERLINK("http://x","y")'), '"\'=HYPERLINK(""http://x"",""y"")"');
  assert.strictEqual(csvCell('+1 555'), "'+1 555");
  assert.strictEqual(csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.strictEqual(csvCell('-cmd'), "'-cmd");
  assert.strictEqual(csvCell(-500), '-500');                 // numbers stay numbers
  assert.strictEqual(csvCell(1234.5), '1234.5');
  assert.strictEqual(csvCell('Ana, composer'), '"Ana, composer"');
  assert.strictEqual(csvCell('Aug 2026'), 'Aug 2026');
});

let failed = 0;
for (const [n, fn] of tests) {
  try { fn(); console.log('ok   ' + n); } catch (e) { failed++; console.log('FAIL ' + n + '\n     ' + (e.stack || e).toString().split('\n').slice(0, 4).join('\n     ')); }
}
console.log('calculator csv tests: ' + (tests.length - failed) + ' of ' + tests.length + ' passed');
process.exit(failed ? 1 : 0);
