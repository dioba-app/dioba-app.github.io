// Tests for paid plans with Paddle (a fake Paddle API, real webhook signatures). Run: node tests/app_billing.test.js
'use strict';
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { open } = require('../app/lib/db');
const secretLib = require('../app/lib/secret');
const studios = require('../app/lib/studios');
const auth = require('../app/lib/auth');
const people = require('../app/lib/people');
const paddle = require('../app/lib/paddle');
const { createApp } = require('../app/server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-billing-'));
secretLib.createSecretFile(path.join(tmp, 'secret.key'));
const secret = secretLib.loadSecret(path.join(tmp, 'secret.key'));
const db = open(path.join(tmp, 'b.db'));
const SECRET = 'pdl_ntfset_' + 'x'.repeat(26);
const pcfg = { sandbox: true, apiBase: 'https://sandbox-api.paddle.com', apiKey: 'pdl_sdbx_apikey_test', clientToken: 'test_' + 'a'.repeat(27),
  webhookSecret: SECRET, prices: { founding: 'pri_founding', monthly: 'pri_monthly' }, required: false };

// The fake Paddle API
const calls = [];
const subs = {};
let apiDown = false;
async function fakePaddle(url, o = {}) {
  const u = new URL(url), body = o.body ? JSON.parse(o.body) : null;
  calls.push({ method: o.method, path: u.pathname, body, auth: o.headers.Authorization });
  const ok = (data) => ({ ok: true, status: 200, json: async () => ({ data }) });
  if (apiDown) return { ok: false, status: 503, json: async () => ({ error: { detail: 'down' } }) };
  if (o.method === 'POST' && u.pathname === '/transactions') return ok({ id: 'txn_' + calls.length + 'abc', checkout: { url: body.checkout.url + '?_ptxn=txn_' + calls.length + 'abc' } });
  const sm = u.pathname.match(/^\/subscriptions\/(sub_\w+)$/);
  if (sm && subs[sm[1]]) return ok(subs[sm[1]]);
  if (/^\/customers\/ctm_\w+\/portal-sessions$/.test(u.pathname)) return ok({ urls: { general: { overview: 'https://sandbox-customer-portal.paddle.com/cpl_123' } } });
  return { ok: false, status: 404, json: async () => ({ error: { detail: 'not found' } }) };
}

function serve(cfg) {
  const s = http.createServer(createApp({ db, secret, config: { baseUrl: 'http://localhost', paddle: cfg }, mail: async () => {}, paddleFetch: fakePaddle, log: { error: () => {}, info: () => {} } }));
  return new Promise((r) => s.listen(0, '127.0.0.1', () => r(s)));
}
let base;
function req(method, p, { form, cookie, headers = {}, rawBody } = {}) {
  return new Promise((resolve, reject) => {
    const data = rawBody != null ? rawBody : form ? new URLSearchParams(form).toString() : null;
    const r = http.request(base + p, { method, headers: Object.assign({}, data != null ? { 'Content-Type': rawBody != null ? 'application/json' : 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(data) } : {}, cookie ? { Cookie: cookie } : {}, headers) }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    });
    r.on('error', reject); if (data != null) r.write(data); r.end();
  });
}
const msg = (r) => decodeURIComponent(String(r.headers.location || '')).replace(/\+/g, ' ');
const csrfOf = (h) => (h.match(/name="csrf" value="([^"]+)"/) || [])[1];
async function login(studioId, personId) {
  const r = await req('POST', '/studio/auth', { form: { token: auth.linkFor(db, studioId, 15, Date.now(), personId) } });
  const cookie = r.headers['set-cookie'][0].split(';')[0];
  return { cookie, csrf: csrfOf((await req('GET', '/studio/', { cookie })).body) };
}
function webhook(evt, { ts = Math.floor(Date.now() / 1000), secret: s = SECRET } = {}) {
  const raw = JSON.stringify(evt);
  const h1 = crypto.createHmac('sha256', s).update(ts + ':' + raw).digest('hex');
  return req('POST', '/studio/paddle/webhook', { rawBody: raw, headers: { 'Paddle-Signature': 'ts=' + ts + ';h1=' + h1 } });
}

const A = studios.addStudio(db, 'Moth Games', 'lead@moth.games');
const edId = people.invite(db, A, { email: 'sam@moth.games', role: 'editor' }, 'lead@moth.games').id;
const tests = [];
const test = (n, fn) => tests.push([n, fn]);
let server, owner, editor;

test('without Paddle settings there is no Plan panel and no pay page', async () => {
  const s = await serve(paddle.config({}));
  base = 'http://127.0.0.1:' + s.address().port;
  const o = await login(A);
  assert.doesNotMatch((await req('GET', '/studio/', { cookie: o.cookie })).body, /id="plan"/);
  assert.strictEqual((await req('GET', '/studio/billing/pay?_ptxn=txn_1')).status, 404);
  s.close();
});

test('a beta studio is free; the owner sees both plans, an editor sees them without buttons', async () => {
  server = await serve(pcfg);
  base = 'http://127.0.0.1:' + server.address().port;
  owner = await login(A); editor = await login(A, edId);
  const h = (await req('GET', '/studio/', { cookie: owner.cookie })).body;
  assert.match(h, /id="plan"/); assert.match(h, /is in the free beta/);
  assert.match(h, /Founding<\/b><div class="price">€99 a year/); assert.match(h, /10 of 10 spots left/); assert.match(h, /€19 a month/);
  assert.strictEqual((h.match(/action="\/studio\/billing\/checkout"/g) || []).length, 2);
  const e = (await req('GET', '/studio/', { cookie: editor.cookie })).body;
  assert.doesNotMatch(e, /action="\/studio\/billing\/checkout"/); assert.match(e, /Only the studio's owner can choose a plan/);
  const r = await req('POST', '/studio/billing/checkout', { cookie: editor.cookie, form: { csrf: editor.csrf, plan: 'founding' } });
  assert.match(msg(r), /Only the owner of Moth Games/);
});

test('choosing a plan creates a Paddle transaction for its price and the studio, and goes to the pay page', async () => {
  const r = await req('POST', '/studio/billing/checkout', { cookie: owner.cookie, form: { csrf: owner.csrf, plan: 'founding' } });
  assert.strictEqual(r.status, 303);
  assert.match(r.headers.location, /^http:\/\/localhost\/studio\/billing\/pay\?_ptxn=txn_\w+$/);
  const c = calls.find((x) => x.path === '/transactions');
  assert.deepStrictEqual(c.body.items, [{ price_id: 'pri_founding', quantity: 1 }]);
  assert.deepStrictEqual(c.body.custom_data, { studio_id: String(A), plan: 'founding' });
  assert.strictEqual(c.auth, 'Bearer pdl_sdbx_apikey_test');
  const txn = r.headers.location.split('_ptxn=')[1];
  assert.deepStrictEqual({ ...db.prepare('SELECT studio_id, plan FROM checkouts WHERE transaction_id = ?').get(txn) }, { studio_id: A, plan: 'founding' });
  const bad = await req('POST', '/studio/billing/checkout', { cookie: owner.cookie, form: { csrf: owner.csrf, plan: 'gold' } });
  assert.match(msg(bad), /isn't available/);
});

test('the pay page loads Paddle only there, with no inline code', async () => {
  const r = await req('GET', '/studio/billing/pay?_ptxn=txn_1abc');
  assert.strictEqual(r.status, 200);
  const csp = r.headers['content-security-policy'];
  assert.match(csp, /script-src 'self' https:\/\/cdn\.paddle\.com/); assert.match(csp, /frame-src https:\/\/\*\.paddle\.com/);
  assert.match(r.body, /data-env="sandbox" data-token="test_a+"/);
  assert.match(r.body, /<script src="https:\/\/cdn\.paddle\.com\/paddle\/v2\/paddle\.js"><\/script><script src="\/assets\/paddle-pay\.js"><\/script>/);
  assert.doesNotMatch(r.body.replace(/<script src="[^"]+"><\/script>/g, ''), /<script/);
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'assets', 'paddle-pay.js')));
  assert.doesNotMatch((await req('GET', '/studio/', { cookie: owner.cookie })).headers['content-security-policy'], /paddle/);   // other pages stay strict
});

test('webhooks need Paddle\'s signature, recent; a valid one activates the plan from Paddle\'s own record', async () => {
  const txn = db.prepare('SELECT transaction_id FROM checkouts WHERE studio_id = ?').get(A).transaction_id;
  subs.sub_moth1 = { id: 'sub_moth1', status: 'active', customer_id: 'ctm_moth', items: [{ price: { id: 'pri_founding' } }], current_billing_period: { ends_at: '2027-12-06T10:00:00Z' }, scheduled_change: null };
  const evt = { event_id: 'evt_1', event_type: 'transaction.completed', occurred_at: new Date().toISOString(), data: { id: txn, subscription_id: 'sub_moth1' } };
  assert.strictEqual((await webhook(evt, { secret: 'pdl_ntfset_wrong' })).status, 401);
  assert.strictEqual((await webhook(evt, { ts: Math.floor(Date.now() / 1000) - 60 })).status, 401);          // older than 5 seconds
  assert.strictEqual((await req('POST', '/studio/paddle/webhook', { rawBody: JSON.stringify(evt) })).status, 401);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM subscriptions').get().n, 0);
  assert.strictEqual((await webhook(evt)).status, 200);
  const s = db.prepare('SELECT * FROM subscriptions WHERE studio_id = ?').get(A);
  assert.strictEqual(s.plan, 'founding'); assert.strictEqual(s.status, 'active'); assert.strictEqual(s.paddle_customer_id, 'ctm_moth');
  const gets = calls.filter((c) => c.path === '/subscriptions/sub_moth1').length;
  assert.strictEqual((await webhook(evt)).status, 200);                                                    // the same event again
  assert.strictEqual(calls.filter((c) => c.path === '/subscriptions/sub_moth1').length, gets, 'a repeated event is handled once');
  const h = (await req('GET', '/studio/', { cookie: owner.cookie })).body;
  assert.match(h, /<b>Founding plan<\/b> · €99 a year/); assert.match(h, /Renews on 2027-12-06/); assert.match(h, /Manage billing/);
});

test('later events update the plan whatever their order; cancelling shows the end date', async () => {
  subs.sub_moth1 = Object.assign({}, subs.sub_moth1, { scheduled_change: { action: 'cancel', effective_at: '2027-12-06T10:00:00Z' } });
  await webhook({ event_id: 'evt_2', event_type: 'subscription.updated', data: { id: 'sub_moth1', status: 'active' } });
  assert.match((await req('GET', '/studio/', { cookie: owner.cookie })).body, /Cancelled: it ends on 2027-12-06/);
  apiDown = true;
  assert.strictEqual((await webhook({ event_id: 'evt_3', event_type: 'subscription.updated', data: { id: 'sub_moth1' } })).status, 500);
  apiDown = false;
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM billing_events WHERE event_id = 'evt_3'").get().n, 0, 'a failed event is retried by Paddle later');
  assert.strictEqual((await webhook({ event_id: 'evt_9', event_type: 'subscription.updated', data: { id: 'sub_unknown', custom_data: { studio_id: '9999' } } })).status, 200);   // not ours: ignored
});

test('Manage billing opens Paddle\'s customer portal; only for the owner', async () => {
  const r = await req('POST', '/studio/billing/portal', { cookie: owner.cookie, form: { csrf: owner.csrf } });
  assert.strictEqual(r.headers.location, 'https://sandbox-customer-portal.paddle.com/cpl_123');
  assert.match(msg(await req('POST', '/studio/billing/portal', { cookie: editor.cookie, form: { csrf: editor.csrf } })), /Only the owner/);
  const again = await req('POST', '/studio/billing/checkout', { cookie: owner.cookie, form: { csrf: owner.csrf, plan: 'monthly' } });
  assert.match(msg(again), /already has a plan/);
});

test('after 10 founding studios only the monthly plan is offered', async () => {
  for (let i = 0; i < 9; i++) {
    const id = studios.addStudio(db, 'Studio ' + i, 's' + i + '@x.games');
    db.prepare("INSERT INTO subscriptions (studio_id, paddle_subscription_id, plan, status, updated_at) VALUES (?, ?, 'founding', 'active', 'x')").run(id, 'sub_f' + i);
  }
  const B = studios.addStudio(db, 'Late Games', 'hi@late.games');
  const b = await login(B);
  const h = (await req('GET', '/studio/', { cookie: b.cookie })).body;
  assert.doesNotMatch(h, /Choose Founding/); assert.match(h, /Choose Monthly/);
  assert.match(msg(await req('POST', '/studio/billing/checkout', { cookie: b.cookie, form: { csrf: b.csrf, plan: 'founding' } })), /founding spots are all taken/);
});

test('once plans are required, a studio without one is read-only, but its owner can still choose a plan', async () => {
  server.close();
  server = await serve(Object.assign({}, pcfg, { required: true }));
  base = 'http://127.0.0.1:' + server.address().port;
  const C = studios.addStudio(db, 'Paywall Games', 'pay@wall.games');
  db.prepare('UPDATE studios SET free = 0 WHERE id = ?').run(C);
  const c = await login(C);
  const h = (await req('GET', '/studio/', { cookie: c.cookie })).body;
  assert.match(h, /class="locked-bar"/); assert.match(h, /Choose a plan/);
  assert.match(h, /<main class="app viewonly">/);
  assert.match(h, /action="\/studio\/billing\/checkout"/);                                  // the owner's way out
  const g = db.prepare('SELECT id FROM games WHERE studio_id = ?').get(C).id;
  const r = await req('POST', '/studio/games/' + g + '/revenue/add', { cookie: c.cookie, form: { csrf: c.csrf, month: '2026-08', amount: '10' } });
  assert.match(msg(r), /read-only until it has a plan/);
  assert.match((await req('POST', '/studio/billing/checkout', { cookie: c.cookie, form: { csrf: c.csrf, plan: 'monthly' } })).headers.location, /\/studio\/billing\/pay\?_ptxn=txn_/);
  // A free beta studio and a paying studio are unaffected
  assert.doesNotMatch((await req('GET', '/studio/', { cookie: (await login(A)).cookie })).body, /class="locked-bar"/);
  // A cancelled plan locks it again
  db.prepare("UPDATE studios SET free = 0 WHERE id = ?").run(A);
  db.prepare("UPDATE subscriptions SET status = 'canceled' WHERE studio_id = ?").run(A);
  assert.match((await req('GET', '/studio/', { cookie: (await login(A)).cookie })).body, /class="locked-bar"/);
});

test('the signature check itself: rotated secrets, garbage headers', () => {
  const raw = Buffer.from('{"a":1}'), ts = Math.floor(Date.now() / 1000);
  const h = (s) => crypto.createHmac('sha256', s).update(ts + ':' + raw).digest('hex');
  assert.ok(paddle.verify(SECRET, 'ts=' + ts + ';h1=' + h('old') + ';h1=' + h(SECRET), raw));
  for (const bad of ['', 'h1=' + h(SECRET), 'ts=' + ts, 'ts=abc;h1=' + h(SECRET), 'ts=' + ts + ';h1=zz']) assert.ok(!paddle.verify(SECRET, bad, raw), bad);
  assert.ok(!paddle.verify('', 'ts=' + ts + ';h1=' + h(''), raw));                        // no secret set: nothing passes
});

(async () => {
  let failed = 0;
  for (const [n, fn] of tests) {
    try { await fn(); console.log('ok   ' + n); } catch (e) { failed++; console.log('FAIL ' + n + '\n     ' + (e.stack || e).toString().split('\n').slice(0, 4).join('\n     ')); }
  }
  if (server) server.close();
  db.close();
  console.log('app billing tests: ' + (tests.length - failed) + ' of ' + tests.length + ' passed');
  process.exit(failed ? 1 : 0);
})();
