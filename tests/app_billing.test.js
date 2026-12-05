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
  webhookSecret: SECRET, required: false, foundingDiscount: 'dsc_founding', prices: { 'indie:monthly': 'pri_indie_m', 'indie:yearly': 'pri_indie_y',
    'studio:monthly': 'pri_studio_m', 'studio:yearly': 'pri_studio_y', 'publisher:monthly': 'pri_pub_m', 'publisher:yearly': 'pri_pub_y' },
  extras: { 'game:monthly': 'pri_xg_m', 'game:yearly': 'pri_xg_y', 'login:monthly': 'pri_xl_m', 'login:yearly': 'pri_xl_y' } };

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
  const pm = u.pathname.match(/^\/subscriptions\/(sub_\w+)\/preview$/);
  if (pm && subs[pm[1]] && o.method === 'PATCH') return ok({ currency_code: 'EUR', update_summary: { result: { action: 'charge', amount: '35000', currency_code: 'EUR' } },
    next_transaction: { billing_period: { starts_at: '2027-01-06T10:00:00Z' }, details: { totals: { grand_total: '39000', currency_code: 'EUR' } } } });
  const sm = u.pathname.match(/^\/subscriptions\/(sub_\w+)$/);
  if (sm && subs[sm[1]] && o.method === 'PATCH') { subs[sm[1]] = Object.assign({}, subs[sm[1]], { items: body.items.map((i) => ({ price: { id: i.price_id }, quantity: i.quantity })) }); return ok(subs[sm[1]]); }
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
  assert.doesNotMatch((await req('GET', '/studio/settings', { cookie: o.cookie })).body, /id="plan"/);
  assert.match((await req('GET', '/studio/plans?choice=indie:monthly', { cookie: o.cookie })).body, /Plans open after the beta/);   // website buttons, before Paddle is set up
  assert.strictEqual((await req('GET', '/studio/billing/pay?_ptxn=txn_1')).status, 404);
  s.close();
});

test('the plans are on the website; Settings shows the studio\'s plan and links to them; the studio page has none', async () => {
  server = await serve(pcfg);
  base = 'http://127.0.0.1:' + server.address().port;
  owner = await login(A); editor = await login(A, edId);
  assert.doesNotMatch((await req('GET', '/studio/', { cookie: owner.cookie })).body, /id="plan"/);
  const h = (await req('GET', '/studio/settings', { cookie: owner.cookie })).body;
  assert.match(h, /id="plan"/); assert.match(h, /<b>Free beta<\/b>/); assert.match(h, /href="\/#pricing">See the plans/);
  assert.match(h, /This studio has 1 of 20 games and 2 of 10 logins\./);
  const site = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  for (const c of ['indie:monthly', 'indie:yearly', 'studio:monthly', 'studio:yearly', 'publisher:monthly', 'publisher:yearly']) assert.ok(site.includes('href="/studio/plans?choice=' + c + '"'), 'website button ' + c);
  const e = (await req('GET', '/studio/settings', { cookie: editor.cookie })).body;
  assert.match(e, /Only the studio's owner can choose a plan/);
  const r = await req('POST', '/studio/billing/checkout', { cookie: editor.cookie, form: { csrf: editor.csrf, choice: 'founding:yearly' } });
  assert.match(msg(r), /Only the owner of Moth Games/);
});

test('a website plan button: log in first if needed, come back to the plan, confirm, then pay', async () => {
  const r = await req('GET', '/studio/plans?choice=studio:yearly');
  assert.strictEqual(r.headers.location, '/studio/login?plan=studio%3Ayearly');
  const next = r.headers['set-cookie'][0];
  assert.match(next, /^dioba_next=%2Fstudio%2Fplans%3Fchoice%3Dstudio%3Ayearly; Path=\/studio; HttpOnly/);
  assert.match((await req('GET', '/studio/login?plan=studio:yearly')).body, /Log in to choose the Studio plan/);
  const login = await req('POST', '/studio/auth', { form: { token: auth.linkFor(db, A) }, headers: { Cookie: next.split(';')[0] } });
  assert.strictEqual(login.headers.location, '/studio/plans?choice=studio:yearly');                 // straight back to the plan
  assert.ok(login.headers['set-cookie'].some((c) => /^dioba_next=; .*Max-Age=0/.test(c)), 'the return address is used once');
  const evil = await req('POST', '/studio/auth', { form: { token: auth.linkFor(db, A) }, headers: { Cookie: 'dioba_next=' + encodeURIComponent('https://evil.example/') } });
  assert.strictEqual(evil.headers.location, '/studio/');                                              // never anywhere else
  const page = await req('GET', '/studio/plans?choice=studio:yearly', { cookie: owner.cookie });
  assert.match(page.body, /You're choosing the <b>Studio plan<\/b> for Moth Games: <b>€195 a year<\/b> as a founding studio \(normally €390 a year\)/);
  assert.match(page.body, /50% off, for as long as you keep a plan, even if you change it\. 10 of 10 founding spots left/);
  assert.match(page.body, /action="\/studio\/billing\/checkout"[\s\S]*name="choice" value="studio:yearly"/);
  assert.match((await req('GET', '/studio/plans?choice=studio:yearly', { cookie: editor.cookie })).body, /Only the owner of Moth Games can choose its plan/);
  assert.strictEqual((await req('GET', '/studio/plans?choice=gold:yearly')).headers.location, '/#pricing');
  assert.strictEqual((await req('GET', '/studio/plans?choice=founding:yearly')).headers.location, '/#pricing');     // no founding plan any more
});

test('choosing a plan creates a Paddle transaction for its price and the studio, with the founding discount, and goes to the pay page', async () => {
  const r = await req('POST', '/studio/billing/checkout', { cookie: owner.cookie, form: { csrf: owner.csrf, choice: 'studio:yearly' } });
  assert.strictEqual(r.status, 303);
  assert.match(r.headers.location, /^http:\/\/localhost\/studio\/billing\/pay\?_ptxn=txn_\w+$/);
  const c = calls.find((x) => x.path === '/transactions');
  assert.deepStrictEqual(c.body.items, [{ price_id: 'pri_studio_y', quantity: 1 }]);
  assert.deepStrictEqual(c.body.custom_data, { studio_id: String(A), plan: 'studio', period: 'yearly' });
  assert.strictEqual(c.body.discount_id, 'dsc_founding');
  assert.strictEqual(c.auth, 'Bearer pdl_sdbx_apikey_test');
  const txn = r.headers.location.split('_ptxn=')[1];
  assert.deepStrictEqual({ ...db.prepare('SELECT studio_id, plan FROM checkouts WHERE transaction_id = ?').get(txn) }, { studio_id: A, plan: 'studio:yearly' });
  for (const choice of ['gold:monthly', 'founding:yearly']) assert.match(msg(await req('POST', '/studio/billing/checkout', { cookie: owner.cookie, form: { csrf: owner.csrf, choice } })), /isn't available/, choice);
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
  subs.sub_moth1 = { id: 'sub_moth1', status: 'active', customer_id: 'ctm_moth', items: [{ price: { id: 'pri_studio_y' } }], discount: { id: 'dsc_founding' }, current_billing_period: { ends_at: '2027-12-06T10:00:00Z' }, scheduled_change: null };
  const evt = { event_id: 'evt_1', event_type: 'transaction.completed', occurred_at: new Date().toISOString(), data: { id: txn, subscription_id: 'sub_moth1' } };
  assert.strictEqual((await webhook(evt, { secret: 'pdl_ntfset_wrong' })).status, 401);
  assert.strictEqual((await webhook(evt, { ts: Math.floor(Date.now() / 1000) - 60 })).status, 401);          // older than 5 seconds
  assert.strictEqual((await req('POST', '/studio/paddle/webhook', { rawBody: JSON.stringify(evt) })).status, 401);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM subscriptions').get().n, 0);
  assert.strictEqual((await webhook(evt)).status, 200);
  const s = db.prepare('SELECT * FROM subscriptions WHERE studio_id = ?').get(A);
  assert.strictEqual(s.plan, 'studio'); assert.strictEqual(s.billing_period, 'yearly'); assert.strictEqual(s.status, 'active'); assert.strictEqual(s.paddle_customer_id, 'ctm_moth');
  assert.strictEqual(s.founding, 1);
  const gets = calls.filter((c) => c.path === '/subscriptions/sub_moth1').length;
  assert.strictEqual((await webhook(evt)).status, 200);                                                    // the same event again
  assert.strictEqual(calls.filter((c) => c.path === '/subscriptions/sub_moth1').length, gets, 'a repeated event is handled once');
  const h = (await req('GET', '/studio/settings', { cookie: owner.cookie })).body;
  assert.match(h, /<b>Studio plan<\/b> · €195 a year · <span class="pill ok">Founding: 50% off for life<\/span>/);
  assert.match(h, /€19\.50 a month<\/button>/);                          // changing plan: founding prices, the discount stays
  assert.strictEqual((await req('GET', '/studio/plans?choice=indie:monthly', { cookie: owner.cookie })).headers.location.split('?')[0], '/studio/settings');   // already paying: change it in Settings assert.match(h, /Renews on 2027-12-06/); assert.match(h, /Manage billing/);
});

test('later events update the plan whatever their order; cancelling shows the end date', async () => {
  subs.sub_moth1 = Object.assign({}, subs.sub_moth1, { scheduled_change: { action: 'cancel', effective_at: '2027-12-06T10:00:00Z' } });
  await webhook({ event_id: 'evt_2', event_type: 'subscription.updated', data: { id: 'sub_moth1', status: 'active' } });
  assert.match((await req('GET', '/studio/settings', { cookie: owner.cookie })).body, /Cancelled: it ends on 2027-12-06/);
  apiDown = true;
  assert.strictEqual((await webhook({ event_id: 'evt_3', event_type: 'subscription.updated', data: { id: 'sub_moth1' } })).status, 500);
  apiDown = false;
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM billing_events WHERE event_id = 'evt_3'").get().n, 0, 'a failed event is retried by Paddle later');
  assert.strictEqual((await webhook({ event_id: 'evt_9', event_type: 'subscription.updated', data: { id: 'sub_unknown', custom_data: { studio_id: '9999' } } })).status, 200);   // not ours: ignored
});

test('Manage billing opens Paddle\'s customer portal through a page on dioba.app (form-action allows only dioba.app); only for the owner', async () => {
  const r = await req('POST', '/studio/billing/portal', { cookie: owner.cookie, form: { csrf: owner.csrf } });
  assert.strictEqual(r.status, 200);
  assert.match(r.body, /<meta http-equiv="refresh" content="0;url=https:\/\/sandbox-customer-portal\.paddle\.com\/cpl_123">/);
  assert.match(r.body, /href="https:\/\/sandbox-customer-portal\.paddle\.com\/cpl_123">Open billing/);
  assert.match(r.headers['content-security-policy'], /form-action 'self'/);
  assert.match(msg(await req('POST', '/studio/billing/portal', { cookie: editor.cookie, form: { csrf: editor.csrf } })), /Only the owner/);
  const again = await req('POST', '/studio/billing/checkout', { cookie: owner.cookie, form: { csrf: owner.csrf, choice: 'indie:monthly' } });
  assert.match(msg(again), /already has a plan/);
});

test('after 10 founding studios, new plans are full price and get no discount', async () => {
  for (let i = 0; i < 9; i++) {
    const id = studios.addStudio(db, 'Studio ' + i, 's' + i + '@x.games');
    db.prepare("INSERT INTO subscriptions (studio_id, paddle_subscription_id, plan, billing_period, founding, status, updated_at) VALUES (?, ?, 'indie', 'monthly', 1, 'active', 'x')").run(id, 'sub_f' + i);
  }
  const B = studios.addStudio(db, 'Late Games', 'hi@late.games');
  const b = await login(B);
  const page = (await req('GET', '/studio/plans?choice=indie:monthly', { cookie: b.cookie })).body;
  assert.match(page, /for Late Games: €19 a month\./); assert.match(page, /Continue to payment/); assert.doesNotMatch(page, /founding/i);
  assert.doesNotMatch((await req('GET', '/studio/settings', { cookie: b.cookie })).body, /50% off/);
  await req('POST', '/studio/billing/checkout', { cookie: b.cookie, form: { csrf: b.csrf, choice: 'indie:monthly' } });
  const c = calls.filter((x) => x.path === '/transactions').pop();
  assert.deepStrictEqual(c.body.items, [{ price_id: 'pri_indie_m', quantity: 1 }]);
  assert.strictEqual(c.body.discount_id, undefined);
});

test('an Indie plan allows 3 games and 3 logins; more is refused, nothing is removed, and a bigger plan is suggested', async () => {
  const D = studios.addStudio(db, 'Small Games', 'hi@small.games');
  db.prepare("INSERT INTO subscriptions (studio_id, paddle_subscription_id, paddle_customer_id, plan, billing_period, status, updated_at) VALUES (?, 'sub_small', 'ctm_small', 'indie', 'monthly', 'active', 'x')").run(D);
  subs.sub_small = { id: 'sub_small', status: 'active', customer_id: 'ctm_small', items: [{ price: { id: 'pri_indie_m' } }], current_billing_period: { ends_at: '2027-01-06T10:00:00Z' } };
  const d = await login(D);
  let r;
  for (const name of ['Second game', 'Third game']) {
    r = await req('POST', '/studio/games/add', { cookie: d.cookie, form: { csrf: d.csrf, name } });
    assert.doesNotMatch(msg(r), /includes/, name);
  }
  r = await req('POST', '/studio/games/add', { cookie: d.cookie, form: { csrf: d.csrf, name: 'Fourth game' } });
  assert.match(msg(r), /The Indie plan includes 3 games\. Add an extra game for €5 a month under Plan in Settings, or change to the Studio plan\./);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM games WHERE studio_id = ?').get(D).n, 3);
  for (const email of ['two@small.games', 'three@small.games']) {
    r = await req('POST', '/studio/people/invite', { cookie: d.cookie, form: { csrf: d.csrf, email, role: 'editor' } });
    assert.match(msg(r), /Invited/, email);
  }
  r = await req('POST', '/studio/people/invite', { cookie: d.cookie, form: { csrf: d.csrf, email: 'four@small.games', role: 'viewer' } });
  assert.match(msg(r), /The Indie plan includes 3 logins/);
  const h = (await req('GET', '/studio/settings', { cookie: d.cookie })).body;
  assert.match(h, /<b>Indie plan<\/b> · €19 a month · <span class="pill ok">Active/); assert.match(h, /3 of 3 games and 3 of 3 logins its plan includes/);
  assert.match(h, /Change plan/); assert.doesNotMatch(h, /<b>Founding<\/b>/); assert.doesNotMatch(h, /50% off/);     // not a founding studio
  assert.match(h, /€19 a month · <b>your plan<\/b>/);
});

test('changing plan first shows Paddle\'s preview and changes nothing; after confirming, the subscription changes and the new limits apply', async () => {
  const D = db.prepare("SELECT id FROM studios WHERE email = 'hi@small.games'").get().id;
  const d = await login(D);
  const patches = calls.filter((c) => c.method === 'PATCH').length;
  let r = await req('POST', '/studio/billing/change', { cookie: d.cookie, form: { csrf: d.csrf, choice: 'studio:yearly' } });
  assert.strictEqual(r.status, 200);
  assert.match(r.body, /From <b>Indie, €19 a month<\/b> to <b>Studio, €390 a year<\/b>/);
  assert.match(r.body, /Paddle charges <b>€350\.00<\/b> now/);
  assert.match(r.body, /After that: <b>€390\.00<\/b> on .*2027.*, then every year/);
  assert.match(r.body, /name="confirm" value="1"[\s\S]*Confirm and pay €350\.00/);
  const sent = calls.filter((c) => c.method === 'PATCH').slice(patches);
  assert.deepStrictEqual(sent.map((c) => c.path), ['/subscriptions/sub_small/preview'], 'only the preview, no change yet');
  assert.deepStrictEqual({ ...db.prepare('SELECT plan FROM subscriptions WHERE studio_id = ?').get(D) }, { plan: 'indie' });
  r = await req('POST', '/studio/billing/change', { cookie: d.cookie, form: { csrf: d.csrf, choice: 'studio:yearly', confirm: '1' } });
  assert.match(msg(r), /Changed to the Studio plan/);
  const patch = calls.filter((c) => c.method === 'PATCH').pop();
  assert.strictEqual(patch.path, '/subscriptions/sub_small');
  assert.deepStrictEqual(patch.body, { items: [{ price_id: 'pri_studio_y', quantity: 1 }], proration_billing_mode: 'prorated_immediately' });
  assert.deepStrictEqual({ ...db.prepare('SELECT plan, billing_period FROM subscriptions WHERE studio_id = ?').get(D) }, { plan: 'studio', billing_period: 'yearly' });
  r = await req('POST', '/studio/games/add', { cookie: d.cookie, form: { csrf: d.csrf, name: 'Fourth game' } });
  assert.doesNotMatch(msg(r), /err=/);
  for (const [choice, re] of [['studio:yearly', /already this studio's plan/], ['founding:yearly', /isn't available/], ['gold:yearly', /isn't available/]]) {
    assert.match(msg(await req('POST', '/studio/billing/change', { cookie: d.cookie, form: { csrf: d.csrf, choice } })), re, choice);
  }
  const ed = db.prepare("SELECT id FROM studio_people WHERE email = 'two@small.games'").get().id;
  const e = await login(D, ed);
  assert.match(msg(await req('POST', '/studio/billing/change', { cookie: e.cookie, form: { csrf: e.csrf, choice: 'publisher:monthly' } })), /Only the owner/);
});

test('extras: an Indie or Studio owner adds games and logins after seeing the price; they raise the limits and follow plan changes', async () => {
  const D = db.prepare("SELECT id FROM studios WHERE email = 'hi@small.games'").get().id;
  const d = await login(D);
  let h = (await req('GET', '/studio/settings', { cookie: d.cookie })).body;
  assert.match(h, /<h3[^>]*>Extras<\/h3>/); assert.match(h, /€50 a year per extra game, €30 a year per extra login/);   // Studio, paid yearly
  const before = calls.filter((c) => c.method === 'PATCH').length;
  let r = await req('POST', '/studio/billing/change', { cookie: d.cookie, form: { csrf: d.csrf, choice: 'studio:yearly', extra_games: '2', extra_logins: '1' } });
  assert.strictEqual(r.status, 200);
  assert.match(r.body, /Change your extras/); assert.match(r.body, /Extra games: 0 → <b>2<\/b> \(€50 a year each\)/); assert.match(r.body, /Extra logins: 0 → <b>1<\/b>/);
  assert.match(r.body, /name="extra_games" value="2"/);
  const prev = calls.filter((c) => c.method === 'PATCH').slice(before);
  assert.deepStrictEqual(prev.map((c) => c.path), ['/subscriptions/sub_small/preview']);
  assert.deepStrictEqual(prev[0].body.items, [{ price_id: 'pri_studio_y', quantity: 1 }, { price_id: 'pri_xg_y', quantity: 2 }, { price_id: 'pri_xl_y', quantity: 1 }]);
  r = await req('POST', '/studio/billing/change', { cookie: d.cookie, form: { csrf: d.csrf, choice: 'studio:yearly', extra_games: '2', extra_logins: '1', confirm: '1' } });
  assert.match(msg(r), /Extras saved: 2 extra games, 1 extra login\./);
  assert.deepStrictEqual({ ...db.prepare('SELECT extra_games, extra_logins FROM subscriptions WHERE studio_id = ?').get(D) }, { extra_games: 2, extra_logins: 1 });
  h = (await req('GET', '/studio/settings', { cookie: d.cookie })).body;
  assert.match(h, /of 12 games and \d+ of 11 logins/);
  for (const [g, re] of [['50', /between 0 and 20/], ['1.5', /between 0 and 20/], ['2', /already this studio's extras/]]) {
    assert.match(msg(await req('POST', '/studio/billing/change', { cookie: d.cookie, form: { csrf: d.csrf, choice: 'studio:yearly', extra_games: g, extra_logins: '1' } })), re, g);
  }
  // Changing plan keeps the extras (in the new billing period), and Publisher drops them
  r = await req('POST', '/studio/billing/change', { cookie: d.cookie, form: { csrf: d.csrf, choice: 'indie:monthly' } });
  assert.match(r.body, /Your extras come with you: 2 extra game\(s\) and 1 extra login\(s\)/);
  assert.deepStrictEqual(calls.filter((c) => c.method === 'PATCH').pop().body.items, [{ price_id: 'pri_indie_m', quantity: 1 }, { price_id: 'pri_xg_m', quantity: 2 }, { price_id: 'pri_xl_m', quantity: 1 }]);
  r = await req('POST', '/studio/billing/change', { cookie: d.cookie, form: { csrf: d.csrf, choice: 'publisher:monthly' } });
  assert.match(r.body, /unlimited games and logins, so your extras end/);
  assert.deepStrictEqual(calls.filter((c) => c.method === 'PATCH').pop().body.items, [{ price_id: 'pri_pub_m', quantity: 1 }]);
  assert.match(msg(await req('POST', '/studio/billing/change', { cookie: d.cookie, form: { csrf: d.csrf, choice: 'publisher:monthly', extra_games: '1' } })), /no extras/);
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
  assert.match((await req('GET', '/studio/plans?choice=indie:monthly', { cookie: c.cookie })).body, /Continue to payment/);   // the owner's way out
  const g = db.prepare('SELECT id FROM games WHERE studio_id = ?').get(C).id;
  const r = await req('POST', '/studio/games/' + g + '/revenue/add', { cookie: c.cookie, form: { csrf: c.csrf, month: '2026-08', amount: '10' } });
  assert.match(msg(r), /read-only until it has a plan/);
  assert.match((await req('POST', '/studio/billing/checkout', { cookie: c.cookie, form: { csrf: c.csrf, choice: 'indie:monthly' } })).headers.location, /\/studio\/billing\/pay\?_ptxn=txn_/);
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
