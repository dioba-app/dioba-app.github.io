// Tests for the Dioba Sync web app (app/server.js) on a real local server. Run: node tests/app_web.test.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { open } = require('../app/lib/db');
const secretLib = require('../app/lib/secret');
const studios = require('../app/lib/studios');
const { createApp } = require('../app/server');

const KEY = 'ABCDEF0123456789ABCDEF0123456789';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-web-'));
secretLib.createSecretFile(path.join(tmp, 'secret.key'));
const secret = secretLib.loadSecret(path.join(tmp, 'secret.key'));
const db = open(path.join(tmp, 'web.db'));
const studioId = studios.addStudio(db, 'Moth <Games>', 'lead@moth.example');
const gameId = db.prepare('SELECT id FROM games WHERE studio_id = ?').get(studioId).id;
const GAME = '/studio/games/' + gameId;

const mails = [];
const steamDays = { '2026/07/15': [{ id: 1, rec: { line_item_type: 'Package', primary_appid: 480, packageid: 1, net_sales_usd: '2000.0000', net_units_sold: 100 } }],
  '2026/08/03': [{ id: 1, rec: { line_item_type: 'Package', primary_appid: 480, packageid: 1, net_sales_usd: '5000.0000', net_units_sold: 200 } }] };
const fakeSteam = async (url) => {
  const q = Object.fromEntries(new URL(url).searchParams);
  if (q.key !== KEY) return Promise.reject(new Error('Steam refused the key (HTTP 403).'));
  if (url.includes('GetChangedDatesForPartner')) return { response: q.highwatermark === '0' ? { dates: Object.keys(steamDays), result_highwatermark: '9' } : { dates: [], result_highwatermark: '9' } };
  const rows = q.highwatermark_id === '0' ? steamDays[q.date].map((r) => r.rec) : [];
  return { response: { results: rows, max_id: rows.length ? '1' : q.highwatermark_id, app_info: [{ appid: 480, app_name: 'Space Game' }] } };
};
const app = createApp({ db, secret, config: { baseUrl: 'http://localhost', serverIp: '38.242.241.27' }, fetchJson: fakeSteam,
  mail: async (m) => { mails.push(m); }, log: { error: () => {} } });
const server = http.createServer(app);

let base;
function req(method, p, { form, cookie, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = form ? new URLSearchParams(form).toString() : null;
    const r = http.request(base + p, { method, headers: Object.assign({}, data ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(data) } : {}, cookie ? { Cookie: cookie } : {}, headers) }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
const csrfOf = (htmlText) => (htmlText.match(/name="csrf" value="([^"]+)"/) || [])[1];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const tests = [];
const test = (n, fn) => tests.push([n, fn]);
let cookie, csrf;

test('pages need a login; unknown emails look the same as known ones', async () => {
  let r = await req('GET', '/studio/');
  assert.strictEqual(r.status, 303); assert.strictEqual(r.headers.location, '/studio/login');
  r = await req('POST', '/studio/login', { form: { email: 'nobody@example.com' } });
  assert.strictEqual(r.headers.location, '/studio/login/sent');
  assert.strictEqual(mails.length, 0);
  r = await req('GET', '/studio/login/sent');
  assert.match(r.body, /Check your email/);
});

test('a login link works once, through a button, and sets a secure session cookie', async () => {
  const r = await req('POST', '/studio/login', { form: { email: 'Lead@Moth.example' } });
  assert.strictEqual(r.headers.location, '/studio/login/sent');
  assert.strictEqual(mails.length, 1);
  assert.strictEqual(mails[0].to, 'lead@moth.example');
  const token = mails[0].text.match(/token=([A-Za-z0-9_-]+)/)[1];
  const page = await req('GET', '/studio/auth?token=' + token);
  assert.match(page.body, /name="token" value="/);     // a GET (e.g. an email scanner) does not log in
  const ok = await req('POST', '/studio/auth', { form: { token } });
  assert.strictEqual(ok.status, 303);
  const set = ok.headers['set-cookie'][0];
  assert.match(set, /HttpOnly/); assert.match(set, /SameSite=Lax/); assert.match(set, /Path=\/;/);
  cookie = set.split(';')[0];
  const again = await req('POST', '/studio/auth', { form: { token } });
  assert.strictEqual(again.status, 400);
  const dash = await req('GET', '/studio/', { cookie });
  assert.strictEqual(dash.status, 200);
  assert.match(dash.body, /Moth &lt;Games&gt;/);         // studio name is escaped
  assert.match(dash.body, /38\.242\.241\.27/);           // the address to allow in Steamworks
  assert.match(dash.headers['content-security-policy'], /frame-ancestors 'none'/);
  csrf = csrfOf(dash.body);
  assert.ok(csrf);
});

test('forms need the CSRF token and must come from this site', async () => {
  let r = await req('POST', GAME + '/settings', { cookie, form: { currency: '$' } });
  assert.strictEqual(r.status, 403);
  r = await req('POST', GAME + '/settings', { cookie, form: { csrf, currency: '$' }, headers: { Origin: 'https://evil.example' } });
  assert.strictEqual(r.status, 403);
});

test('a wrong key is refused and not saved; the right key connects and syncs', async () => {
  let r = await req('POST', '/studio/steam/key', { cookie, form: { csrf, key: 'WRONG0123456789WRONG0123456789AB' } });
  assert.match(decodeURIComponent(r.headers.location), /didn't accept the key/);
  assert.ok(!db.prepare('SELECT 1 FROM steam_keys WHERE studio_id = ?').get(studioId));
  r = await req('POST', '/studio/steam/key', { cookie, form: { csrf, key: KEY } });
  assert.match(decodeURIComponent(r.headers.location), /Steam is connected/);
  for (let i = 0; i < 50 && !db.prepare("SELECT 1 FROM sync_runs WHERE studio_id = ? AND status = 'ok'").get(studioId); i++) await wait(20);
  const home = await req('GET', '/studio/', { cookie });
  assert.match(home.body, /Key ending in <code>6789<\/code>/);
  assert.ok(!home.body.includes(KEY));
  const dash = await req('GET', GAME, { cookie });
  assert.match(dash.body, /Jul 2026/); assert.match(dash.body, /Aug 2026/);
  assert.match(dash.body, /€1,400\.00/);                  // 2000 USD less 30%, rate 1
});

test('settings and a month override change the revenue', async () => {
  await req('POST', GAME + '/settings', { cookie, form: { csrf, currency: '€', steam_cut_pct: '30', usd_rate: '0.9', start_month: '', apps: '' } });
  await req('POST', GAME + '/revenue/2026-08', { cookie, form: { csrf, steam_cut_pct: '', usd_rate: '', other: '150', override: '' } });
  let dash = await req('GET', GAME, { cookie });
  assert.match(dash.body, /€1,260\.00/);                  // July: 2000 x 0.7 x 0.9
  assert.match(dash.body, /€3,300\.00/);                  // August: 5000 x 0.7 x 0.9 + 150
  await req('POST', GAME + '/revenue/2026-08', { cookie, form: { csrf, other: '150', override: '3,250.50' } });
  dash = await req('GET', GAME, { cookie });
  assert.match(dash.body, /€3,250\.50/);
  const bad = await req('POST', GAME + '/settings', { cookie, form: { csrf, steam_cut_pct: '150' } });
  assert.match(decodeURIComponent(bad.headers.location), /err=/);
});


test('the Revenue page saves every month at once with one button, or nothing if one month is wrong', async () => {
  const page = (await req('GET', GAME, { cookie })).body;
  assert.strictEqual((page.match(/>Save revenue</g) || []).length, 1, 'one Save button');
  assert.doesNotMatch(page, /action="[^"]*\/revenue\/\d{4}-\d{2}"/, 'no per-month forms');
  assert.match(page, /name="other\.2026-08"/);
  const months = [...new Set([...page.matchAll(/name="override\.(\d{4}-\d{2})"/g)].map((m) => m[1]))];
  assert.ok(months.length >= 2, 'needs two months');
  const [m1, m2] = months;
  let r = await req('POST', GAME + '/revenue/save', { cookie, form: { csrf, ['override.' + m1]: '1234.50', ['other.' + m2]: 'abc' } });
  assert.match(decodeURIComponent(r.headers.location), /Nothing was saved/);
  r = await req('POST', GAME + '/revenue/save', { cookie, form: { csrf, ['override.' + m1]: '1234.50', ['other.' + m2]: '20' } });
  assert.match(decodeURIComponent(r.headers.location), /ok=Saved 2 months\./);
  const after = (await req('GET', GAME, { cookie })).body;
  assert.match(after, new RegExp('name="override\\.' + m1 + '" inputmode="decimal" value="1234\\.50"'));
  assert.match(after, new RegExp('name="other\\.' + m2 + '" inputmode="decimal" value="20\\.00"'));
  r = await req('POST', GAME + '/revenue/save', { cookie, form: { csrf, ['override.' + m1]: '1234.50', ['other.' + m2]: '20' } });
  assert.match(decodeURIComponent(r.headers.location), /Nothing to save/);
});

test('login links are rate limited', async () => {
  let last;
  for (let i = 0; i < 7; i++) last = await req('POST', '/studio/login', { form: { email: 'lead@moth.example' }, headers: { 'X-Real-IP': '9.9.9.9' } });
  assert.strictEqual(last.status, 429);
});

test('delete everything needs DELETE typed, then removes the studio and logs out', async () => {
  let r = await req('POST', '/studio/delete', { cookie, form: { csrf, confirm: 'delete' } });
  assert.match(decodeURIComponent(r.headers.location), /Type DELETE/);
  r = await req('POST', '/studio/delete', { cookie, form: { csrf, confirm: 'DELETE' } });
  assert.match(r.body, /Everything is deleted/);
  assert.ok(!db.prepare('SELECT 1 FROM studios WHERE id = ?').get(studioId));
  for (const t of ['steam_keys', 'sales', 'sessions', 'login_tokens', 'studio_settings', 'revenue_months', 'games', 'history']) {
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM ' + t).get().n, 0, t);
  }
  r = await req('GET', '/studio/', { cookie });
  assert.strictEqual(r.headers.location, '/studio/login');
});

server.listen(0, '127.0.0.1', async () => {
  base = 'http://127.0.0.1:' + server.address().port;
  let passed = 0;
  for (const [n, fn] of tests) {
    try { await fn(); passed++; } catch (e) { console.error('FAIL: ' + n + '\n', e); process.exitCode = 1; }
  }
  console.log('app web tests: ' + passed + ' of ' + tests.length + ' passed');
  server.close(); db.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* Windows file locks */ }
});
