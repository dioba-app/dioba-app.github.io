// Tests for self-serve sign-up at /signup and the early-beta warning. Run: node tests/app_signup.test.js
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-signup-'));
secretLib.createSecretFile(path.join(tmp, 'secret.key'));
const secret = secretLib.loadSecret(path.join(tmp, 'secret.key'));
const db = open(path.join(tmp, 's.db'));
const mails = [];
const server = http.createServer(createApp({ db, secret, config: { baseUrl: 'http://localhost' }, mail: async (m) => { mails.push(m); }, log: { error: () => {}, info: () => {} } }));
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
const tokenOf = (m) => (m.text.match(/token=([A-Za-z0-9_-]+)/) || [])[1];
const count = () => db.prepare('SELECT COUNT(*) AS n FROM studios').get().n;
const tests = [];
const test = (n, fn) => tests.push([n, fn]);

test('the sign-up page: studio name, email, a hidden spam trap, and the big early-beta warning', async () => {
  const r = await req('GET', '/signup');
  assert.strictEqual(r.status, 200);
  assert.match(r.body, /<form method="post" action="\/signup"/);
  assert.match(r.body, /name="studio_name"/); assert.match(r.body, /name="email"/);
  assert.match(r.body, /class="hp"[^>]*>.*name="website"/);
  assert.match(r.body, /class="beta-warning"[\s\S]*Early beta: expect bugs\.[\s\S]*check every amount/);
  assert.match(r.body, /Free during the beta, with no card/);
  assert.strictEqual((await req('GET', '/studio/signup?plan=indie:monthly')).headers.location, '/signup?plan=indie:monthly');
  assert.match((await req('GET', '/studio/login')).body, /href="\/signup">Create one<\/a>/);
});

test('signing up emails a link; nothing is created until it is used; the link creates the studio, logs in and works once', async () => {
  const before = count();
  let r = await req('POST', '/signup', { form: { studio_name: '  Moth   Games ', email: 'Lead@Moth.Example' } });
  assert.strictEqual(r.status, 303); assert.strictEqual(r.headers.location, '/signup/sent');
  assert.strictEqual(count(), before, 'no account yet');
  const m = mails.pop();
  assert.strictEqual(m.to, 'lead@moth.example'); assert.strictEqual(m.subject, 'Confirm your Dioba Sync account');
  assert.match(m.text, /Moth Games/); assert.match(m.text, /early beta/);
  const t = tokenOf(m);
  assert.match(m.text, /http:\/\/localhost\/signup\/confirm\?token=/);
  assert.match((await req('GET', '/signup/sent')).body, /Check your email/);
  assert.match((await req('GET', '/signup/confirm?token=' + t)).body, /<form method="post" action="\/signup\/confirm"/);   // a link scanner opening it changes nothing
  assert.strictEqual(count(), before);
  const sent = mails.length;
  r = await req('POST', '/signup/confirm', { form: { token: t } });
  assert.strictEqual(r.status, 303); assert.strictEqual(r.headers.location, '/studio/');
  // the new account gets a welcome email: the studio's name, the next steps, and no login token in it
  assert.strictEqual(mails.length, sent + 1, 'one welcome email');
  const w = mails[mails.length - 1];
  assert.strictEqual(w.to, 'lead@moth.example'); assert.strictEqual(w.subject, 'Welcome to Dioba Sync: your account is ready');
  assert.match(w.text, /Moth Games/); assert.match(w.text, /Getting started:/); assert.match(w.text, /early beta/);
  assert.match(w.html, /Moth Games/); assert.doesNotMatch(w.text + w.html, /token=/);
  const cookie = [].concat(r.headers['set-cookie'])[0].split(';')[0];
  const st = db.prepare("SELECT * FROM studios WHERE email = 'lead@moth.example'").get();
  assert.strictEqual(st.name, 'Moth Games'); assert.strictEqual(st.free, 1, 'a free beta studio');
  assert.strictEqual(db.prepare("SELECT role FROM studio_people WHERE studio_id = ?").get(st.id).role, 'owner');
  assert.ok(db.prepare("SELECT 1 FROM history WHERE studio_id = ? AND what = 'Account created'").get(st.id));
  const home = await req('GET', '/studio/', { cookie });
  assert.match(home.body, /Welcome to Dioba Sync/);
  assert.match(home.body, /class="beta-bar"[^>]*><b>Early beta: expect bugs\.<\/b>/);
  const sent2 = mails.length;
  r = await req('POST', '/signup/confirm', { form: { token: t } });
  assert.strictEqual(r.status, 400); assert.match(r.body, /That link has expired/);
  assert.strictEqual(count(), before + 1);
  assert.strictEqual(mails.length, sent2, 'a used link sends no second welcome');
});

test('an address that already has a login gets a login link instead, and the page says the same', async () => {
  const before = count();
  const r = await req('POST', '/signup', { form: { studio_name: 'Copycat', email: 'lead@moth.example' } });
  assert.strictEqual(r.headers.location, '/signup/sent');
  const m = mails.pop();
  assert.strictEqual(m.subject, 'Your Dioba login link');
  assert.match(m.text, /\/studio\/auth\?token=/);
  assert.strictEqual(count(), before);
});

test('mistakes are explained and keep what was typed; the spam trap and other sites are refused quietly', async () => {
  let r = await req('POST', '/signup', { form: { studio_name: 'Lantern', email: 'not-an-email' } });
  assert.strictEqual(r.status, 400); assert.match(r.body, /That email address looks wrong/); assert.match(r.body, /value="Lantern"/);
  r = await req('POST', '/signup', { form: { studio_name: '', email: 'a@b.games' } });
  assert.match(r.body, /Give your studio a name/);
  const n = mails.length;
  r = await req('POST', '/signup', { form: { studio_name: 'Bot', email: 'bot@spam.example', website: 'http://spam' } });
  assert.strictEqual(r.headers.location, '/signup/sent'); assert.strictEqual(mails.length, n, 'no email for a bot');
  r = await req('POST', '/signup', { form: { studio_name: 'X', email: 'x@y.games' }, headers: { Origin: 'https://evil.example' } });
  assert.strictEqual(r.status, 403);
  assert.strictEqual((await req('POST', '/signup/confirm', { form: { token: 'nope' } })).status, 400);
});

test('from a plan button: the plan is carried through the email, and after confirming they go on to it', async () => {
  const page = (await req('GET', '/signup?plan=studio:yearly')).body;
  assert.match(page, /go straight on to the Studio plan/); assert.match(page, /name="plan" value="studio:yearly"/);
  await req('POST', '/signup', { form: { studio_name: 'Harbor', email: 'hi@harbor.games', plan: 'studio:yearly' } });
  const r = await req('POST', '/signup/confirm', { form: { token: tokenOf(mails.pop()) } });
  assert.strictEqual(r.headers.location, '/studio/plans?choice=studio:yearly');
  await req('POST', '/signup', { form: { studio_name: 'Evil', email: 'e@vil.games', plan: 'https://evil.example' } });
  assert.strictEqual((await req('POST', '/signup/confirm', { form: { token: tokenOf(mails.pop()) } })).headers.location, '/studio/');
});

test('link emails are capped per address per day and for the whole site, with the same page either way', async () => {
  const mails2 = [];
  const app2 = http.createServer(createApp({ db, secret, config: { baseUrl: 'http://localhost', mailPerAddressDay: 2, mailPerHour: 3 },
    mail: async (m) => { mails2.push(m.to); }, log: { error: () => {}, info: () => {} } }));
  await new Promise((r) => app2.listen(0, '127.0.0.1', r));
  const post = (form) => new Promise((resolve, reject) => {
    const data = new URLSearchParams(form).toString();
    const r = http.request('http://127.0.0.1:' + app2.address().port + '/signup', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(data) } },
      (res) => { res.resume(); res.on('end', () => resolve(res)); });
    r.on('error', reject); r.write(data); r.end();
  });
  try {
    for (let i = 0; i < 3; i++) assert.strictEqual((await post({ studio_name: 'Flood', email: 'victim@flood.example' })).headers.location, '/signup/sent');
    assert.deepStrictEqual(mails2, ['victim@flood.example', 'victim@flood.example'], 'two a day to one address');
    for (const e of ['a@site.example', 'b@site.example']) assert.strictEqual((await post({ studio_name: 'S', email: e })).headers.location, '/signup/sent');
    assert.strictEqual(mails2.length, 3, 'three an hour for the whole site');
  } finally { app2.close(); }
});

test('DIOBA_BETA_NOTICE=0 turns the warning off', async () => {
  process.env.DIOBA_BETA_NOTICE = '0';
  try { assert.doesNotMatch((await req('GET', '/signup')).body, /class="beta-warning"|Early beta/); }
  finally { delete process.env.DIOBA_BETA_NOTICE; }
});

server.listen(0, '127.0.0.1', async () => {
  base = 'http://127.0.0.1:' + server.address().port;
  let failed = 0;
  for (const [n, fn] of tests) {
    try { await fn(); console.log('ok   ' + n); } catch (e) { failed++; console.log('FAIL ' + n + '\n     ' + String(e.stack || e).split('\n').slice(0, 4).join('\n     ')); }
  }
  console.log('signup tests: ' + (tests.length - failed) + ' of ' + tests.length + ' passed');
  server.close(); db.close();
  process.exit(failed ? 1 : 0);
});
