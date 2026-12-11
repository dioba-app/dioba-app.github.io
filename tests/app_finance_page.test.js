// Tests for the Finances page (/studio/finance) and its CSV download. Run: node tests/app_finance_page.test.js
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
const people = require('../app/lib/people');
const demo = require('../app/lib/demo');
const pf = require('../app/lib/pages-finance');
const { createApp } = require('../app/server');

const KEY = 'ABCDEF0123456789ABCDEF0123456789';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-finpage-'));
secretLib.createSecretFile(path.join(tmp, 'secret.key'));
const secret = secretLib.loadSecret(path.join(tmp, 'secret.key'));
const db = open(path.join(tmp, 'finpage.db'));

/* ---------- fixtures ---------- */
const A = studios.addStudio(db, 'Moth Games', 'lead@moth.example');
const B = studios.addStudio(db, 'Other Studio', 'boss@other.example');
const empty = studios.addStudio(db, 'Empty Studio', 'hi@empty.example');
const refill = studios.addStudio(db, 'Refill Studio', 'hi@refill.example');
const gameA = db.prepare('SELECT id FROM games WHERE studio_id = ?').get(A).id;              // all apps
const g480 = Number(db.prepare("INSERT INTO games (studio_id, name, apps, steam_cut_pct, usd_rate, created_at) VALUES (?, 'Space Game', '480', 30, 0.5, 'x')").run(A).lastInsertRowid);
const gameB = db.prepare('SELECT id FROM games WHERE studio_id = ?').get(B).id;
db.prepare("UPDATE studio_settings SET currency = '€' WHERE studio_id = ?").run(A);

const insert = db.prepare(`INSERT INTO sales (studio_id, date, line_item_type, appid, packageid, country, platform, currency, net_units,
  gross_usd4, returns_usd4, tax_usd4, net_usd4, gross_units, returned_units, activated_units, discount_pct, discount_id, sale_type)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
function sale(studio, r) {
  r = Object.assign({ type: 'Package', pkg: '1001', app: '480', country: 'DE', platform: 'Windows', cur: 'EUR', gross: 0, returns: 0, tax: 0, net: 0,
    gu: 0, ru: 0, nu: 0, au: 0, pct: 0, did: '', st: 'Steam' }, r);
  insert.run(studio, r.date, r.type, r.app, r.pkg, r.country, r.platform, r.cur, r.nu, r.gross, r.returns, r.tax, r.net, r.gu, r.ru, r.au, r.pct, r.did, r.st);
}
// Studio A, March 2026 (usd4: 10,000 = $1): gross $250.50, refunds $15.00, tax $20.00, net $215.50
sale(A, { date: '2026-03-02', gross: 1000000, returns: -100000, tax: 150000, net: 750000, gu: 5, ru: 1, nu: 4 });
sale(A, { date: '2026-03-04', country: 'US', platform: 'Mac', cur: 'USD', gross: 1005000, tax: 50000, net: 955000, gu: 3, nu: 3, pct: 25, did: '77' });
sale(A, { date: '2026-03-10', app: '999', pkg: '2002', country: 'FR', platform: 'Linux', gross: 500000, returns: -50000, net: 450000, gu: 2, ru: 1, nu: 1 });
sale(A, { date: '2026-03-12', au: 3, platform: 'Unknown', cur: '', st: 'Retail' });
// February, for the previous period
sale(A, { date: '2026-02-10', gross: 500000, net: 500000, gu: 2, nu: 2 });
// Studio B: the same IDs and dates, with names that must never show for A
sale(B, { date: '2026-03-03', gross: 99990000, net: 99990000, gu: 999, nu: 999, did: '77', pct: 50 });
const names = db.prepare('INSERT INTO steam_names (studio_id, kind, steam_id, name) VALUES (?,?,?,?)');
names.run(A, 'app', '480', 'Space Game'); names.run(A, 'package', '1001', 'Space <script>alert(1)</script> Edition');
names.run(A, 'app', '999', '=HYPERLINK("http://evil.example","click")'); names.run(A, 'package', '2002', '@SUM(A1:A9)');
names.run(B, 'package', '1001', 'B secret package'); names.run(B, 'app', '480', 'B secret app');
db.prepare("INSERT INTO steam_discounts (studio_id, discount_id, name) VALUES (?, '77', 'Spring Sale'), (?, '77', 'B secret sale')").run(A, B);
// A studio with Steam connected and its whole history being downloaded again
sale(refill, { date: '2026-03-02', gross: 10000, net: 10000, gu: 1, nu: 1 });
studios.setKey(db, secret, refill, KEY);

const app = createApp({ db, secret, config: { baseUrl: 'http://localhost' }, mail: async () => {}, log: { error: () => {} } });
const server = http.createServer(app);
let base;
function req(p, cookie) {
  return new Promise((resolve, reject) => {
    http.get(base + p, { headers: cookie ? { Cookie: cookie } : {} }, (res) => {
      let b = ''; res.setEncoding('utf8'); res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    }).on('error', reject);
  });
}
const cookieFor = (email) => 'dioba_session=' + auth.consumeLogin(db, auth.requestLogin(db, email).token).cookie;
const csvRows = (body) => body.replace(/^﻿/, '').trim().split('\r\n');

const tests = [];
const test = (n, fn) => tests.push([n, fn]);
let me, other;

test('the page and the CSV need a login', async () => {
  for (const p of ['/studio/finance', '/studio/finance?period=all', '/studio/finance.csv', '/studio/finance/']) {
    const r = await req(p);
    assert.strictEqual(r.status, 303, p);
    assert.strictEqual(r.headers.location, '/studio/login', p);
  }
  me = cookieFor('lead@moth.example'); other = cookieFor('boss@other.example');
});

test('a studio with Steam sales sees KPIs, charts and tables, and nothing of another studio', async () => {
  const r = await req('/studio/finance?period=custom&from=2026-03-01&to=2026-03-31', me);
  assert.strictEqual(r.status, 200);
  const b = r.body;
  assert.match(b, /<h1 class="h1">Finances<\/h1>/);
  assert.match(b, /aria-current="page">Finances</);                     // the nav link
  for (const v of ['$250.50', '$15.00', '$20.00', '$215.50']) assert.ok(b.includes(v), v);   // gross, refunds, tax, net
  assert.match(b, /2 units · 6\.0% refund rate/);
  assert.ok(b.includes('$64.65'), 'Steam\'s 30% cut of $215.50');
  assert.ok(b.includes('$150.85'), 'payout in USD for all games');
  assert.match(b, /Key activations<\/h3><p class="k-val">3</);
  assert.match(b, /class="chart-spark/);
  assert.match(b, /<figure class="chart chart-line">/);
  assert.match(b, /<figure class="chart chart-bars">/);
  assert.match(b, /chart-hbars/);
  assert.match(b, /chart-share/);
  for (const t of ['United States', 'Germany', 'France', 'Windows', 'macOS', 'Linux', 'Full price', '25% off', 'Spring Sale']) assert.ok(b.includes(t), t);
  assert.ok(b.includes('Space &lt;script&gt;alert(1)&lt;/script&gt; Edition') && !b.includes('<script>alert(1)'), 'names are escaped');
  assert.ok(!/B secret|99,99/.test(b), 'nothing from studio B');
  assert.match(b, /href="\/studio\/finance\.csv\?game=all&amp;period=custom&amp;from=2026-03-01&amp;to=2026-03-31"/);
  assert.match(b, /Nothing in the previous period|▲|▼/);
  assert.strictEqual((b.match(/<script/g) || []).length, (b.match(/<script src="\/assets\/[^"]+"><\/script>/g) || []).length, 'no inline scripts');
  // Compared with February: gross was $50, so gross is up and the arrow is "good"
  const feb = await req('/studio/finance?period=custom&from=2026-03-01&to=2026-03-31', me);
  assert.match(feb.body, /compared with the 31 days before \(Jan 29, 2026 to Feb 28, 2026\)/);
  assert.match(feb.body, /<p class="chg good">.*?Up<\/span> 401%/);
  assert.match(feb.body, /Refunds<\/h3>.*?Nothing in the previous period/);
});

test('filters: one game, each period, custom dates and junk input', async () => {
  let r = await req('/studio/finance?game=' + g480 + '&period=custom&from=2026-03-01&to=2026-03-31', me);
  assert.strictEqual(r.status, 200);
  assert.ok(r.body.includes('$200.50') && !r.body.includes('$250.50'), 'only app 480');
  assert.ok(!r.body.includes('France'));
  assert.match(r.body, /<option value="\d+" selected>Space Game<\/option>/);
  assert.ok(r.body.includes('€'), 'payout in the studio\'s currency for one game');
  assert.match(r.body, /at 1 USD = 0\.5 €/);
  for (const [period, re] of [['30d', /Feb 11, 2026 to Mar 12, 2026/], ['90d', /Dec 13, 2025 to Mar 12, 2026/], ['12m', /Mar 13, 2025 to Mar 12, 2026/],
    ['ytd', /Jan 1, 2026 to Mar 12, 2026/], ['all', /Feb 10, 2026 to Mar 12, 2026/]]) {
    r = await req('/studio/finance?period=' + period, me);
    assert.strictEqual(r.status, 200, period);
    assert.match(r.body, re, period);
    assert.match(r.body, new RegExp('value="' + period + '" aria-pressed="true"'), period);
  }
  r = await req('/studio/finance?period=custom&from=2026-03-04&to=2026-03-04', me);
  assert.match(r.body, /<b>Mar 4, 2026<\/b>/);
  assert.ok(r.body.includes('$100.50'));
  for (const q of ['period=%3Cscript%3Ex', 'period=custom&from=2026-13-45&to=nope', 'game=abc&period=12m', 'game=99999999999999&period=all', 'from=%22%3E%3Cb%3E&period=custom', 'period[]=x&game[]=1']) {
    r = await req('/studio/finance?' + q, me);
    assert.strictEqual(r.status, 200, q);
    assert.ok(!r.body.includes('<script>x') && !r.body.includes('""><b>'), q);
  }
  r = await req('/studio/finance?period=custom&from=2020-01-01&to=2020-01-31', me);
  assert.match(r.body, /No Steam sales in this period/);
  assert.ok(!r.body.includes('finance.csv'), 'no CSV link without sales');
});

test('another studio\'s game id falls back to all of this studio\'s games', async () => {
  let r = await req('/studio/finance?game=' + gameB + '&period=all', me);
  assert.strictEqual(r.status, 200);
  assert.ok(!/B secret|99,99/.test(r.body));
  assert.match(r.body, /<option value="all" selected>All games<\/option>/);
  r = await req('/studio/finance.csv?game=' + gameB + '&period=all', me);
  assert.ok(!r.body.includes('B secret') && !r.body.includes('9999.00'));
  assert.strictEqual(csvRows(r.body).length, 1 + 5);
  // And B sees only its own
  r = await req('/studio/finance?period=all', other);
  assert.ok(r.body.includes('$9,999.00') && !r.body.includes('Space Game'));
  r = await req('/studio/finance?game=' + g480 + '&period=all', other);
  assert.ok(!r.body.includes('Space Game') && r.body.includes('$9,999.00'));
});

test('the CSV: a header, one row per stored row, safe for spreadsheets', async () => {
  const r = await req('/studio/finance.csv?period=custom&from=2026-03-01&to=2026-03-31', me);
  assert.strictEqual(r.status, 200);
  assert.match(r.headers['content-type'], /^text\/csv; charset=utf-8/);
  assert.strictEqual(r.headers['content-disposition'], 'attachment; filename="dioba-steam-2026-03-01-2026-03-31.csv"');
  assert.strictEqual(r.headers['cache-control'], 'no-store');
  const rows = csvRows(r.body);
  assert.strictEqual(rows[0], 'date,appid,app_name,packageid,package_name,line_item_type,country,platform,currency,gross_units,returned_units,net_units,activated_units,discount_pct,gross_usd,returns_usd,tax_usd,net_usd');
  assert.strictEqual(rows.length, 1 + 4);
  assert.strictEqual(rows[1], '2026-03-02,480,Space Game,1001,Space <script>alert(1)</script> Edition,Package,DE,Windows,EUR,5,1,4,0,0,100.00,-10.00,15.00,75.00');
  assert.strictEqual(rows[3], '2026-03-10,999,"\'=HYPERLINK(""http://evil.example"",""click"")",2002,\'@SUM(A1:A9),Package,FR,Linux,EUR,2,1,1,0,0,50.00,-5.00,0.00,45.00');
  // One game only
  const one = await req('/studio/finance.csv?game=' + g480 + '&period=custom&from=2026-03-01&to=2026-03-31', me);
  assert.strictEqual(csvRows(one.body).length, 1 + 3);
  // The cell rule
  assert.strictEqual(pf.cell('-12.50'), '-12.50');
  assert.strictEqual(pf.cell('-1+2'), "'-1+2");
  assert.strictEqual(pf.cell('+44 1234'), "'+44 1234");
  assert.strictEqual(pf.cell('\tx'), "'\tx");
  assert.strictEqual(pf.cell('a,b'), '"a,b"');
  assert.strictEqual(pf.cell(7), '7');
});

test('a viewer sees the page with its filters', async () => {
  people.invite(db, A, { email: 'books@publisher.example', role: 'viewer' }, 'lead@moth.example');
  const viewer = cookieFor('books@publisher.example');
  const r = await req('/studio/finance?period=all', viewer);
  assert.strictEqual(r.status, 200);
  assert.ok(r.body.includes('View only'));
  assert.ok(!r.body.includes('<fieldset class="viewonly" disabled>') && !r.body.includes('app viewonly'), 'filters stay usable');
  assert.match(r.body, /<form class="panel fbar" method="get"/);
  assert.ok(r.body.includes('$300.50'));
  const c = await req('/studio/finance.csv?period=all', viewer);
  assert.strictEqual(csvRows(c.body).length, 1 + 5);
});

test('empty states: no Steam data, and Steam history being refilled', async () => {
  const e = cookieFor('hi@empty.example');
  let r = await req('/studio/finance', e);
  assert.strictEqual(r.status, 200);
  assert.match(r.body, /Connect Steam to see your finances/);
  assert.match(r.body, /href="\/studio\/">Connect Steam on the Studio page/);
  assert.ok(!r.body.includes('<form class="panel fbar"'));
  r = await req('/studio/finance.csv', e);
  assert.strictEqual(csvRows(r.body).length, 1);
  r = await req('/studio/finance', cookieFor('hi@refill.example'));
  assert.match(r.body, /Steam history is being refilled/);
  assert.ok(r.body.includes('$1.00'));
});

test('the demo studio has sample Steam sales on the page, and the home page links to it', async () => {
  const id = demo.create(db);
  const c = 'dioba_session=' + auth.consumeLogin(db, auth.linkFor(db, id, 5)).cookie;
  let r = await req('/studio/finance', c);
  assert.strictEqual(r.status, 200);
  assert.ok(!r.body.includes('Connect Steam to see'));
  assert.match(r.body, /Sample sales made up for the demo/);
  assert.match(r.body, /<figure class="chart chart-line">/);
  r = await req('/studio/finance?period=all', c);
  assert.match(r.body, /Sale [0-9]{4} - 25% off/);
  assert.match(r.body, /Tidewater/);
  assert.ok(r.body.includes('Full price') && r.body.includes('Windows'));
  r = await req('/studio/', c);
  assert.match(r.body, /href="\/studio\/finance">See your finances/);
  assert.match(r.body, /sample Steam sales/);
  assert.ok(!r.body.includes('typed revenue instead'));
});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  let passed = 0;
  for (const [n, fn] of tests) {
    try { await fn(); passed++; } catch (e) { console.error('FAIL: ' + n + '\n', e); process.exitCode = 1; }
  }
  server.close(); db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(passed + '/' + tests.length + ' finance page tests passed');
})();
