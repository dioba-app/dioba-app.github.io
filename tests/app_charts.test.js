// Tests for the server-rendered SVG/HTML charts (app/lib/charts.js). Run: node tests/app_charts.test.js
// With CHARTS_PREVIEW_DIR set, also writes <dir>/index.html showing every chart type with realistic sample data.
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const charts = require('../app/lib/charts');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; } catch (e) { console.error('FAIL ' + name); throw e; }
}
const count = (s, re) => (s.match(re) || []).length;
const clean = (s) => {
  assert.ok(!/NaN|undefined|Infinity|\[object/.test(s), 'no NaN/undefined/Infinity in output');
  assert.ok(!/<script/i.test(s), 'no script');
  assert.ok(!/\son[a-z]+\s*=/i.test(s), 'no event handler attributes');
  assert.ok(!/(href|src)\s*=/.test(s), 'no external resources');
};

/* ---------- sample data: 90 days of Steam sales with a launch spike and a seasonal sale ---------- */
function sample() {
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const labels = [], gross = [], returns = [], tax = [], net = [], units = [], returned = [];
  const start = Date.UTC(2026, 8, 1); // Sep 1, 2026 = launch day
  for (let d = 0; d < 90; d++) {
    const date = new Date(start + d * 864e5);
    labels.push(date.toISOString().slice(0, 10));
    const sale = d >= 55 && d <= 68; // Autumn sale, 40 % off
    const weekend = [0, 6].includes(date.getUTCDay()) ? 1.25 : 1;
    const quiet = d === 40 ? 0.25 : 1; // a quiet day when a batch of earlier purchases was refunded -> negative net
    const u = Math.round((45 + 1100 * Math.exp(-d / 5) + 120 * Math.exp(-d / 25) + (sale ? 140 : 0)) * weekend * quiet * (0.85 + rnd() * 0.3));
    const price = sale ? 11.99 : 19.99;
    const g = u * price;
    const r = d === 40 ? 38 : Math.round(u * ((d < 10 ? 0.075 : 0.05) + rnd() * 0.025));
    const rv = r * 19.99;
    const t = (g - rv) * 0.09;
    gross.push(+g.toFixed(2)); returns.push(+rv.toFixed(2)); tax.push(+t.toFixed(2)); net.push(+(g - rv - t).toFixed(2));
    units.push(u); returned.push(r);
  }
  return { labels, gross, returns, tax, net, units, returned };
}
const S = sample();
const usd = (n) => charts.compact(n, '$');
const usdFull = (n) => (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pctF = (n) => (n * 100).toFixed(1) + '%';
const weeks = (arr, sum = true) => { const out = []; for (let i = 0; i < arr.length; i += 7) { const part = arr.slice(i, i + 7); out.push(sum ? part.reduce((a, b) => a + b, 0) : part[0]); } return out; };
const countries = [['United States', 41230.5], ['Germany', 12880], ['United Kingdom', 9050.25], ['France', 7420], ['Canada', 6010], ['Brazil', 5320], ['Russia', 4990], ['Poland', 4410], ['Japan', 3920], ['Australia', 3600], ['China', 3350], ['Netherlands', 2400], ['Sweden', 1980], ['Spain', 1870], ['Korea, Republic of', 1500], ['Other countries', 8700]];

/* ---------- compact / full ---------- */
test('compact', () => {
  const c = charts.compact;
  assert.strictEqual(c(0), '0');
  assert.strictEqual(c(999), '999');
  assert.strictEqual(c(1234), '1.2K');
  assert.strictEqual(c(12345), '12.3K');
  assert.strictEqual(c(123456), '123K');
  assert.strictEqual(c(999999), '1M');
  assert.strictEqual(c(999.7), '1K');
  assert.strictEqual(c(2500000), '2.5M');
  assert.strictEqual(c(3.2e9), '3.2B');
  assert.strictEqual(c(-1500), '-1.5K');
  assert.strictEqual(c(-1500, '$'), '-$1.5K');
  assert.strictEqual(c(0.065), '0.07');
  assert.strictEqual(c(12.34), '12.3');
  assert.strictEqual(c(NaN), '–');
  assert.strictEqual(c(null), '–');
  assert.strictEqual(c('42'), '42');
  assert.strictEqual(charts.full(12345.678), '12,345.68');
});

/* ---------- line ---------- */
test('line: structure, accessibility, tooltips, end labels', () => {
  const html = charts.line({ labels: S.labels, series: [{ key: 'gross', label: 'Gross', values: S.gross }, { key: 'net', label: 'Net', values: S.net }, { key: 'returns', label: 'Refunds', values: S.returns }], format: usd, tipFormat: usdFull, ariaLabel: 'Sales over time' });
  clean(html);
  assert.strictEqual(count(html, /<svg /g), 5, 'five widths');
  assert.ok(/viewBox="0 0 300 260"/.test(html) && /viewBox="0 0 1080 260"/.test(html));
  assert.strictEqual(count(html, /role="img"/g), 5);
  for (const m of html.matchAll(/aria-labelledby="([^"]+)"/g)) for (const id of m[1].split(' ')) assert.ok(html.includes('id="' + id + '"'), 'label target ' + id);
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
  assert.strictEqual(new Set(ids).size, ids.length, 'ids unique');
  assert.strictEqual(count(html, /class="hit"/g), 90 * 5, 'one tooltip band per day per width');
  assert.ok(html.includes('<title>Sep 1, 2026\nGross: $'), 'tooltip lists every series with a long date');
  assert.ok(/class="s t-1"/.test(html) && /class="s t-2"/.test(html) && /class="s t-refund"/.test(html), 'refunds get the refund tone, others slots 1, 2');
  assert.ok(html.includes('chart-legend') && html.includes('key-line'), 'legend with line keys for 2+ series');
  assert.ok(count(html, /class="end"/g) >= 4, 'last values labelled');
  assert.ok(html.includes('Sales over time'));
  // fewer x labels on the narrow rendering than the wide one
  const xs = html.split('<svg ').slice(1).map((s) => count(s, /class="xtick"/g));
  assert.ok(xs[0] < xs[4] && xs[0] >= 2, 'x labels thin out: ' + xs);
  // negative net day -> a tick below zero
  assert.ok(/class="ytick"[^>]*>-\$/.test(html), 'negative ticks for negative values');
});
test('line: escaping, single series area, empty, zeros, one point, gaps', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const html = charts.line({ labels: ['a"b', evil], series: [{ key: 'k', label: evil, values: [1, 2] }], ariaLabel: evil });
  assert.ok(!html.includes('<img'), 'escaped');
  assert.ok(html.includes('&lt;img'), 'escaped text present');
  assert.ok(html.includes('class="ar"'), 'single series gets an area wash');
  assert.ok(!html.includes('chart-legend'), 'no legend for one series');
  for (const e of [charts.line({}), charts.line({ labels: [], series: [] }), charts.line({ labels: ['2026-01-01'], series: [{ key: 'a', values: [null] }] })]) {
    assert.ok(e.includes('No data for this period') && e.includes('chart-empty'));
  }
  const zeros = charts.line({ labels: S.labels.slice(0, 30), series: [{ key: 'g', label: 'Gross', values: new Array(30).fill(0) }] });
  clean(zeros);
  assert.strictEqual(count(zeros.split('<svg ')[1], /class="ytick"/g), 1, 'all zeros: just the 0 line');
  const one = charts.line({ labels: ['2026-09-01'], series: [{ key: 'g', label: 'Gross', values: [123] }, { key: 'n', label: 'Net', values: [100] }] });
  clean(one);
  assert.ok(one.includes('class="dot t-1"') && one.includes('class="dot t-2"'), 'one point: dots');
  const gap = charts.line({ labels: ['2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04', '2026-09-05'], series: [{ key: 'r', label: 'Rate', values: [0.05, 0.06, null, 0.04, 0.05] }], format: pctF });
  clean(gap);
  assert.strictEqual(count(gap.split('<svg ')[1], /class="ln"/g), 2, 'null breaks the line');
  assert.ok(gap.includes('Rate: –'), 'missing value in tooltip');
  const huge = charts.line({ labels: ['2026-01', '2026-02', '2026-03'], series: [{ key: 'g', label: 'Gross', values: [1.2e9, 3.4e9, 2.2e9] }] });
  clean(huge);
  assert.ok(/>\d(\.\d)?B</.test(huge), 'billions abbreviate on the axis');
  assert.ok(huge.includes('Jan 2026'), 'month labels with year');
  assert.ok(huge.includes('<title>Feb 2026\n'), 'month tooltip');
});
test('line: weeks detected; tone and >5 series', () => {
  const html = charts.line({ labels: ['2026-09-07', '2026-09-14', '2026-09-21'], series: [1, 2, 3, 4, 5, 6].map((k) => ({ key: 's' + k, label: 'S' + k, values: [k, k + 1, k + 2] })).concat([{ key: 'x', label: 'X', tone: 'refund', values: [1, 1, 1] }]) });
  clean(html);
  assert.ok(html.includes('Week of Sep 7, 2026'));
  assert.ok(/class="s t-5"/.test(html) && /class="s t-other"/.test(html), '6th series is grey, never a new hue');
  assert.strictEqual(count(html.split('<svg ')[1], /class="s t-refund"/g), 1);
});

/* ---------- bars ---------- */
test('bars: grouped, stacked, negatives, caps', () => {
  const lab = S.labels.filter((_, i) => i % 7 === 0);
  const html = charts.bars({ labels: lab, series: [{ key: 'units', label: 'Units sold', values: weeks(S.units) }, { key: 'returned', label: 'Units refunded', values: weeks(S.returned) }], ariaLabel: 'Units sold and refunded' });
  clean(html);
  assert.strictEqual(count(html, /<svg /g), 5);
  assert.strictEqual(count(html, /class="grp"/g), lab.length * 5, 'one tooltip group per period');
  assert.ok(html.includes('class="bar t-1"') && html.includes('class="bar t-refund"'));
  assert.ok(html.includes('Week of Sep 1, 2026'), 'weekly tooltip');
  assert.ok(!html.includes('class="cap"'), 'no cap labels on grouped bars');
  const st = charts.bars({ labels: ['2026-07', '2026-08', '2026-09'], series: [{ key: 'a', label: 'Base game', values: [100, 200, -50] }, { key: 'b', label: 'DLC', values: [50, 0, 20] }], stacked: true });
  clean(st);
  assert.ok(st.includes('class="cap"'), 'stack totals on caps (<= 12 periods)');
  assert.ok(/class="ytick"[^>]*>-/.test(st), 'negative axis');
  const one = charts.bars({ labels: ['2026-09'], series: [{ key: 'u', label: 'Units', values: [0] }] });
  clean(one);
  assert.ok(!one.includes('class="bar'), 'zero draws nothing');
  assert.ok(charts.bars({ labels: [], series: [] }).includes('No data for this period'));
});

/* ---------- hbars ---------- */
test('hbars: ranked, escaped, sub, other, negative', () => {
  const html = charts.hbars({ items: countries.map(([label, value]) => ({ label, value, sub: Math.round(value / 15) + ' units' })), format: usd, tipFormat: usdFull, ariaLabel: 'Net sales by country' });
  clean(html.replace(/style="--[^"]*"/g, ''));
  assert.strictEqual(count(html, /class="hb-row/g), countries.length);
  assert.ok(html.includes('hb-row t-other'), 'Other countries is grey');
  assert.ok(html.includes('--w:1"'), 'largest bar is full length');
  assert.ok(html.includes('title="United States: $41,230.50 (2749 units)"'));
  assert.ok(html.includes('$41.2K'));
  const evil = charts.hbars({ items: [{ label: '<b>x</b>', value: 5, sub: '"q"' }] });
  assert.ok(!evil.includes('<b>x') && evil.includes('&lt;b&gt;') && evil.includes('&quot;q&quot;'));
  const neg = charts.hbars({ items: [{ label: 'A', value: 100 }, { label: 'B', value: -40 }] });
  clean(neg);
  assert.ok(neg.includes('hb-neg') && neg.includes('hb-bar neg'));
  assert.ok(charts.hbars({ items: [] }).includes('No data for this period'));
});

/* ---------- share ---------- */
test('share: percentages, zero items, fold, empty', () => {
  const html = charts.share({ items: [{ label: 'Windows', value: 85120 }, { label: 'macOS', value: 9400 }, { label: 'Linux', value: 4100 }, { label: 'Other/unknown', value: 380 }], format: usd, ariaLabel: 'Net sales by platform' });
  clean(html.replace(/style="--[^"]*"/g, ''));
  const pcts = [...html.matchAll(/--f:([\d.]+)/g)].map((m) => +m[1]);
  assert.ok(Math.abs(pcts.reduce((a, b) => a + b, 0) - 100) < 0.01, 'shares sum to 100');
  assert.ok(html.includes('>86%<'), 'big share printed in its block');
  assert.ok(html.includes('lg-pct">9.5%'), 'small share percentage in the legend');
  assert.ok(html.includes('t-other'), 'Other/unknown is grey');
  assert.ok(html.includes('aria-label="Net sales by platform: Windows 86%'), 'accessible name lists the parts');
  const z = charts.share({ items: [{ label: 'Full price', value: 100 }, { label: 'Discounted', value: 0 }] });
  assert.strictEqual(count(z, /class="sh-seg/g), 1, 'zero part draws nothing');
  assert.ok(z.includes('Discounted'), 'but is in the legend');
  const many = charts.share({ items: 'ABCDEFGH'.split('').map((l, i) => ({ label: l, value: 10 - i })) });
  assert.strictEqual(count(many, /<li>/g), 6, 'folded to 5 + Other');
  assert.ok(many.includes('>Other<'));
  assert.ok(charts.share({ items: [{ label: 'x', value: 0 }] }).includes('No data for this period'));
  assert.ok(charts.share({ items: [{ label: 'x', value: -5 }] }).includes('No data for this period'));
});

/* ---------- spark, legend, CSS ---------- */
test('spark, legend, CSS', () => {
  const sp = charts.spark({ values: weeks(S.gross), ariaLabel: 'Gross sales trend', format: usd });
  clean(sp);
  assert.ok(sp.startsWith('<svg class="chart-spark"') && sp.includes('role="img"') && sp.includes('<title>Gross sales trend: latest $'));
  assert.ok(charts.spark({ values: [] }).includes('chart-spark-empty'));
  clean(charts.spark({ values: [0, 0, 0] }));
  clean(charts.spark({ values: [5] }));
  assert.ok(charts.spark({ values: [1, 2], tone: 'refund' }).includes('sp-dot t-refund'));
  const lg = charts.legend([{ key: 'gross', label: 'Gross <x>' }, { key: 'returns', label: 'Refunds' }]);
  assert.ok(lg.includes('Gross &lt;x&gt;') && lg.includes('t-1') && lg.includes('t-refund'));
  assert.strictEqual(charts.legend([]), '');
  assert.ok(typeof charts.CSS === 'string' && charts.CSS.includes('.chart') && charts.CSS.includes('@container'));
  assert.ok(!/url\(|@import/.test(charts.CSS), 'CSS loads nothing external');
});

console.log('app_charts: ' + passed + ' tests passed');

/* ---------- preview page ---------- */
if (process.env.CHARTS_PREVIEW_DIR) {
  const dir = process.env.CHARTS_PREVIEW_DIR;
  fs.mkdirSync(dir, { recursive: true });
  const tokens = fs.readFileSync(path.join(__dirname, '..', 'assets', 'tokens.css'), 'utf8').replace(/@font-face\s*\{[^}]*\}/g, '');
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const wl = S.labels.filter((_, i) => i % 7 === 0);
  const tile = (label, value, sp) => '<div class="tile"><div class="tl">' + label + '</div><div class="tv">' + value + '</div>' + sp + '</div>';
  const wg = weeks(S.gross), wr = weeks(S.returns);
  const refundRate = wr.map((r, i) => (wg[i] ? r / wg[i] : null));
  const panel = (title, body, cls = '') => '<section class="panel ' + cls + '"><h2>' + title + '</h2>' + body + '</section>';
  const body =
    '<h1 class="h1">Charts preview</h1><p class="muted">Sample: 90 days from launch (Sep 1, 2026), Autumn sale Oct 26 – Nov 8, refunds ~6 %, one chargeback-heavy day (Oct 11) with negative net. Resize the window: the charts switch rendering at container widths 360 / 520 / 760 / 1000 px.</p>' +
    '<div class="tiles">' +
    tile('Gross sales', usd(sum(S.gross)), charts.spark({ values: weeks(S.gross), ariaLabel: 'Gross sales by week', format: usd })) +
    tile('Refunds', usd(sum(S.returns)), charts.spark({ values: weeks(S.returns), ariaLabel: 'Refunds by week', format: usd, tone: 'refund' })) +
    tile('Net sales', usd(sum(S.net)), charts.spark({ values: weeks(S.net), ariaLabel: 'Net sales by week', format: usd })) +
    tile('Units sold', charts.compact(sum(S.units)), charts.spark({ values: weeks(S.units), ariaLabel: 'Units by week' })) +
    tile('Empty spark', '–', charts.spark({ values: [], ariaLabel: 'Nothing' })) +
    '</div>' +
    panel('Sales over time (daily, 90 points)', charts.line({ labels: S.labels, series: [{ key: 'gross', label: 'Gross', values: S.gross }, { key: 'net', label: 'Net', values: S.net }, { key: 'returns', label: 'Refunds', values: S.returns }], format: usd, tipFormat: usdFull, ariaLabel: 'Sales over time' })) +
    '<div class="grid">' +
    panel('Units sold and refunded (weekly)', charts.bars({ labels: wl, series: [{ key: 'units', label: 'Units sold', values: weeks(S.units) }, { key: 'returned', label: 'Units refunded', values: weeks(S.returned) }], ariaLabel: 'Units sold and refunded' })) +
    panel('Refund rate (weekly)', charts.line({ labels: wl, series: [{ key: 'rate', label: 'Refund rate', values: refundRate, tone: 'refund' }], format: pctF, ariaLabel: 'Refund rate' })) +
    '</div>' +
    '<div class="grid">' +
    panel('Countries (net)', charts.hbars({ items: countries.map(([label, value]) => ({ label, value, sub: Math.round(value / 14).toLocaleString('en-US') + ' units · ' + (4 + (label.length % 5)) + '% refunded' })), format: usd, tipFormat: usdFull, ariaLabel: 'Net sales by country' })) +
    '<div>' +
    panel('Platforms', charts.share({ items: [{ label: 'Windows', value: 85120 }, { label: 'macOS', value: 9400 }, { label: 'Linux', value: 4100 }, { label: 'Other/unknown', value: 380 }], format: usd, tipFormat: usdFull, ariaLabel: 'Net sales by platform' })) +
    panel('Full price vs discounted', charts.share({ items: [{ label: 'Full price', value: 71200, tone: '1' }, { label: 'Discounted', value: 27800, tone: '2' }], format: usd, tipFormat: usdFull, ariaLabel: 'Gross sales at full price and discounted' })) +
    panel('Products (stacked, monthly)', charts.bars({ labels: ['2026-09', '2026-10', '2026-11'], series: [{ key: 'base', label: 'Base game', values: [61200, 18800, 21900] }, { key: 'dlc', label: 'DLC', values: [0, 4200, 6100] }, { key: 'ost', label: 'Soundtrack', values: [2100, 900, 1200] }], stacked: true, format: usd, tipFormat: usdFull, ariaLabel: 'Gross by product' })) +
    '</div></div>' +
    panel('Sales over time (weekly, as the page will show 90 days)', charts.line({ labels: wl, series: [{ key: 'gross', label: 'Gross', values: weeks(S.gross) }, { key: 'net', label: 'Net', values: weeks(S.net) }], format: usd, tipFormat: usdFull, ariaLabel: 'Weekly sales' })) +
    '<h2 class="h3 edge">Edge cases</h2><div class="grid">' +
    panel('Empty', charts.line({ labels: [], series: [], ariaLabel: 'Sales' })) +
    panel('All zeros', charts.line({ labels: S.labels.slice(0, 30), series: [{ key: 'g', label: 'Gross', values: new Array(30).fill(0) }], format: usd, ariaLabel: 'Zero sales' })) +
    panel('One point', charts.line({ labels: ['2026-09-01'], series: [{ key: 'gross', label: 'Gross', values: [12345] }, { key: 'net', label: 'Net', values: [10100] }], format: usd, ariaLabel: 'One day' })) +
    panel('Negative net (bars)', charts.bars({ labels: S.labels.slice(36, 46), series: [{ key: 'net', label: 'Net', values: S.net.slice(36, 46) }], format: usd, tipFormat: usdFull, ariaLabel: 'Net per day' })) +
    panel('Huge numbers (monthly)', charts.line({ labels: ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12', '2027-01', '2027-02'], series: [{ key: 'g', label: 'Gross', values: [1.2e9, 3.4e9, 2.2e9, 2.9e9, 3.1e9, 2.8e9, 3.3e9, 4.1e9, 3.9e9, 4.4e9, 5.2e9, 6.8e9, 3.3e9, 3.1e9] }], format: usd, ariaLabel: 'Huge' })) +
    panel('hbars with a negative', charts.hbars({ items: [{ label: 'Germany', value: 1200 }, { label: 'France', value: 300 }, { label: 'A very long country name that must be cut', value: 150 }, { label: 'Chargeback land', value: -420 }], format: usd, ariaLabel: 'Net by country' })) +
    '</div>';
  const page = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Charts preview</title><style>' + tokens + '\n' + charts.CSS +
    '\n.app{padding:var(--s-6) 0 var(--s-8)} .panel{background:var(--surface);border:1px solid var(--line);border-radius:var(--r-lg);padding:var(--s-5);margin:0 0 var(--s-5);min-width:0} .panel h2{font-size:1.15rem;margin:0 0 var(--s-3)}' +
    ' .grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:var(--s-5)} .grid>*{min-width:0} .muted{color:var(--ink-soft);font-size:var(--t-small)} .edge{margin:var(--s-6) 0 var(--s-3)}' +
    ' .tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(10rem,1fr));gap:var(--s-3);margin:var(--s-5) 0} .tile{background:var(--surface);border:1px solid var(--line);border-radius:var(--r-lg);padding:var(--s-4)} .tl{font-size:var(--t-small);color:var(--ink-soft)} .tv{font-size:1.5rem;font-weight:650;margin:2px 0 var(--s-2);font-variant-numeric:proportional-nums}' +
    ' @media (max-width:860px){.grid{grid-template-columns:minmax(0,1fr)}}</style></head><body><div class="container"><main class="app">' + body + '</main></div></body></html>';
  fs.writeFileSync(path.join(dir, 'index.html'), page);
  console.log('preview written to ' + path.join(dir, 'index.html'));
}
