// Security regressions from the December 2026 penetration test: caps on the emails a studio's actions send, notices
// that only Dioba can write, unused invites that can't block a sign-up, broken cookies and backslash addresses.
// Run: node tests/app_security.test.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { open } = require('../app/lib/db');
const secretLib = require('../app/lib/secret');
const studios = require('../app/lib/studios');
const auth = require('../app/lib/auth');
const games = require('../app/lib/games');
const team = require('../app/lib/team');
const people = require('../app/lib/people');
const signup = require('../app/lib/signup');
const { createApp } = require('../app/server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-security-'));
secretLib.createSecretFile(path.join(tmp, 'secret.key'));
const secret = secretLib.loadSecret(path.join(tmp, 'secret.key'));
const db = open(path.join(tmp, 's.db'));
const mails = [];
const server = http.createServer(createApp({ db, secret, config: { baseUrl: 'http://localhost', studioMailPerDay: 40, recipientMailPerDay: 5 },
  mail: async (m) => { mails.push(m); }, log: { error: () => {}, info: () => {} } }));

const A = studios.addStudio(db, 'Moth Games', 'lead@moth.games');
const gA = games.list(db, A)[0];
db.prepare('INSERT INTO revenue_months (game_id, studio_id, month, override_cents) VALUES (?, ?, ?, ?)').run(gA.id, A, '2026-08', 100000);
const G = '/studio/games/' + gA.id;

let base;
function req(method, p, { form, cookie, headers } = {}) {
  return new Promise((resolve, reject) => {
    const data = form ? new URLSearchParams(form).toString() : null;
    const r = http.request(base + p, { method, headers: Object.assign({}, data ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(data) } : {},
      cookie ? { Cookie: cookie } : {}, headers || {}) }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
function rawStatus(requestLine) {
  return new Promise((resolve) => {
    const s = net.connect(server.address().port, '127.0.0.1', () => s.write(requestLine + '\r\nHost: dioba.app\r\nConnection: close\r\n\r\n'));
    let b = ''; s.on('data', (c) => { b += c; }); s.on('end', () => resolve(Number(b.split(' ')[1])));
  });
}
const csrfOf = (h) => (h.match(/name="csrf" value="([^"]+)"/) || [])[1];
const msg = (r) => decodeURIComponent(String(r.headers.location || '')).replace(/\+/g, ' ');
let me;

const tests = [];
const test = (n, fn) => tests.push([n, fn]);

test('setup: the owner logs in', async () => {
  const r = await req('POST', '/studio/auth', { form: { token: auth.linkFor(db, A) } });
  const cookie = r.headers['set-cookie'][0].split(';')[0];
  me = { cookie, csrf: csrfOf((await req('GET', '/studio/', { cookie })).body) };
  assert.ok(me.csrf);
});

test('inviting, removing and inviting the same address again stops at the daily cap for that address', async () => {
  const before = mails.length;
  let last;
  for (let i = 0; i < 8; i++) {
    last = await req('POST', '/studio/people/invite', { cookie: me.cookie, form: { csrf: me.csrf, email: 'stranger@inbox.example.com', role: 'viewer' } });
    const p = db.prepare('SELECT id FROM studio_people WHERE email = ?').get('stranger@inbox.example.com');
    await req('POST', '/studio/people/' + p.id + '/remove', { cookie: me.cookie, form: { csrf: me.csrf } });
  }
  assert.strictEqual(mails.length - before, 5, 'five emails to one address a day, then none');
  assert.match(msg(last), /as many emails as it allows for today/);
});

test('"Tell them" on paid, undone and done again, also stops at the cap', async () => {
  team.add(db, games.get(db, A, gA.id), { name: 'Ana', email: 'ana@studio-mail.com', share_pct: '10', starts: 'first' });
  const ana = db.prepare('SELECT id FROM team_members WHERE email = ?').get('ana@studio-mail.com');
  await req('POST', G + '/payouts/2026-08/send', { cookie: me.cookie, form: { csrf: me.csrf, confirm: '1' } });   // 1 email to Ana
  const before = mails.length;
  let last;
  for (let i = 0; i < 8; i++) {
    last = await req('POST', G + '/payouts/2026-08/paid/' + ana.id, { cookie: me.cookie, form: { csrf: me.csrf, notify: '1' } });
    await req('POST', G + '/payouts/2026-08/paid/' + ana.id, { cookie: me.cookie, form: { csrf: me.csrf, undo: '1' } });
  }
  assert.strictEqual(mails.length - before, 4, 'the statement plus four notes make five');
  assert.match(msg(last), /wasn't sent: Dioba has sent as many emails/);
});

test('a studio has a daily cap across all addresses too', async () => {
  const sent = () => mails.filter((m) => /invited you/.test(m.subject)).length;
  const before = sent();
  for (let i = 0; i < 45; i++) {
    await req('POST', '/studio/people/invite', { cookie: me.cookie, form: { csrf: me.csrf, email: 'p' + i + '@many.example.com', role: 'viewer' } });
    const p = db.prepare('SELECT id FROM studio_people WHERE email = ?').get('p' + i + '@many.example.com');
    if (p) await req('POST', '/studio/people/' + p.id + '/remove', { cookie: me.cookie, form: { csrf: me.csrf } });
  }
  assert.ok(sent() - before < 40, 'stopped by the studio cap (40 in this test, counting the emails sent before)');
});

test('a notice from Dioba shows; the same words typed into a link by someone else do not', async () => {
  const r = await req('POST', G + '/rename', { cookie: me.cookie, form: { csrf: me.csrf, name: 'Moth' } });
  assert.match(r.headers.location, /ok=Renamed\.&n=[A-Za-z0-9_-]{22}$/);
  assert.match((await req('GET', r.headers.location, { cookie: me.cookie })).body, /class="notice" role="status">Renamed\./);
  const fake = 'Your Steam key leaked. Email support@evil.example now.';
  for (const q of ['?err=' + encodeURIComponent(fake), '?err=' + encodeURIComponent(fake) + '&n=AAAAAAAAAAAAAAAAAAAAAA', '?ok=' + encodeURIComponent('Renamed.') + r.headers.location.slice(-25).replace('ok', 'err')]) {
    assert.doesNotMatch((await req('GET', '/studio/' + q, { cookie: me.cookie })).body, /evil\.example|class="notice err"/, q);
  }
});

test('an invite nobody used no longer stops that address from signing up for its own studio', async () => {
  const evil = studios.addStudio(db, 'Squatter', 'boss@squatter.example.com');
  people.invite(db, evil, { email: 'founder@real-studio.com', role: 'viewer' }, 'boss@squatter.example.com');
  const s = signup.start(db, { studio_name: 'Real Studio', email: 'founder@real-studio.com' });
  assert.strictEqual(s.kind, 'new');
  const done = signup.finish(db, s.token);
  assert.ok(done.created);
  assert.notStrictEqual(done.studioId, evil);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM studio_people WHERE studio_id = ? AND email = ?').get(evil, 'founder@real-studio.com').n, 0);
  assert.ok(db.prepare("SELECT 1 FROM history WHERE studio_id = ? AND what LIKE 'Invite withdrawn%'").get(evil));
});

test('an invite that was used still means a login: signing up sends a login link', async () => {
  const p = people.invite(db, A, { email: 'editor@moth-games.com', role: 'editor' }, 'lead@moth.games');
  auth.consumeLogin(db, auth.linkFor(db, A, 15, Date.now(), p.id));
  assert.ok(db.prepare('SELECT joined_at FROM studio_people WHERE id = ?').get(p.id).joined_at);
  assert.strictEqual(signup.start(db, { studio_name: 'Other', email: 'editor@moth-games.com' }).kind, 'login');
});

test('a broken cookie from anywhere never breaks a page', async () => {
  assert.strictEqual((await req('GET', '/studio/login', { headers: { Cookie: 'a=%E0%A4%A; x=%' } })).status, 200);
});

test('addresses with a backslash are refused (nginx and the app would read them differently)', async () => {
  assert.strictEqual(await rawStatus('GET /studio/..\\internal/accounts HTTP/1.1'), 400);
  assert.strictEqual(await rawStatus('GET /studio/%5c..%5cinternal/accounts HTTP/1.1'), 400);
  assert.strictEqual(await rawStatus('GET /studio/login HTTP/1.1'), 200);
});

test('asking for a login link answers as fast for a real account as for an unknown address (the email goes out after)', async () => {
  const slow = http.createServer(createApp({ db, secret, config: { baseUrl: 'http://localhost' }, log: { error: () => {}, info: () => {} },
    mail: () => new Promise((r) => setTimeout(r, 400)) }));   // a mail server that takes 0.4 s
  await new Promise((r) => slow.listen(0, '127.0.0.1', r));
  const time = async (email) => { const t = Date.now(); await new Promise((resolve) => {
    const data = 'email=' + encodeURIComponent(email);
    const r = http.request('http://127.0.0.1:' + slow.address().port + '/studio/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': data.length } }, (res) => { res.resume(); res.on('end', resolve); });
    r.end(data); }); return Date.now() - t; };
  const known = await time('lead@moth.games'), unknown = await time('nobody@nowhere-at-all.com');
  slow.close();
  assert.ok(known < 200 && unknown < 200, 'known ' + known + ' ms, unknown ' + unknown + ' ms');
});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  let ok = 0;
  for (const [n, fn] of tests) {
    try { await fn(); ok++; console.log('ok   ' + n); } catch (e) { console.log('FAIL ' + n + '\n     ' + String(e.stack || e).split('\n').slice(0, 4).join('\n     ')); }
  }
  console.log('app security tests: ' + ok + ' of ' + tests.length + ' passed');
  server.close();
  process.exit(ok === tests.length ? 0 : 1);
})();
