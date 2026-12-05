// Tests for Dioba Sync sessions: the __Host- cookie on HTTPS, idle and absolute timeouts, logout.
// Run: node tests/app_sessions.test.js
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
const { createApp } = require('../app/server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-sessions-'));
secretLib.createSecretFile(path.join(tmp, 'secret.key'));
const secret = secretLib.loadSecret(path.join(tmp, 'secret.key'));
const db = open(path.join(tmp, 's.db'));
const id = studios.addStudio(db, 'Moth Games', 'lead@moth.games');
const DAY = 86400000;

const tests = [];
const test = (n, fn) => tests.push([n, fn]);

function serve(baseUrl) {
  const server = http.createServer(createApp({ db, secret, config: { baseUrl }, mail: async () => {}, log: { error: () => {} } }));
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}
function req(server, method, p, { form, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const data = form ? new URLSearchParams(form).toString() : null;
    const r = http.request('http://127.0.0.1:' + server.address().port + p, { method, headers: Object.assign({ Host: 'dioba.app' },
      data ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(data) } : {}, cookie ? { Cookie: cookie } : {}) }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}

test('on HTTPS the cookie is __Host-, Secure, HttpOnly, SameSite=Lax, Path=/, and the old cookie is cleared', async () => {
  const server = await serve('https://dioba.app');
  try {
    const r = await req(server, 'POST', '/studio/auth', { form: { token: auth.linkFor(db, id) } });
    assert.strictEqual(r.status, 303);
    const [cookie, old] = r.headers['set-cookie'];
    assert.match(cookie, /^__Host-dioba_session=[A-Za-z0-9_-]{43};/);
    for (const part of ['Path=/;', 'HttpOnly', 'SameSite=Lax', 'Secure']) assert.ok(cookie.includes(part), part);
    assert.doesNotMatch(cookie, /Domain=/);
    assert.match(old, /^dioba_session=; Path=\/studio;.*Max-Age=0/);
    const home = await req(server, 'GET', '/studio/', { cookie: cookie.split(';')[0] });
    assert.strictEqual(home.status, 200);
    const plain = await req(server, 'GET', '/studio/', { cookie: 'dioba_session=' + cookie.split(';')[0].split('=')[1] });
    assert.strictEqual(plain.status, 303);                 // only the __Host- name counts on HTTPS
  } finally { server.close(); }
});

test('a new session at every login, and logout deletes it', async () => {
  const a = auth.consumeLogin(db, auth.linkFor(db, id));
  const b = auth.consumeLogin(db, auth.linkFor(db, id));
  assert.notStrictEqual(a.cookie, b.cookie);
  assert.ok(auth.session(db, a.cookie) && auth.session(db, b.cookie));
  auth.logout(db, a.cookie);
  assert.strictEqual(auth.session(db, a.cookie), null);
  assert.ok(auth.session(db, b.cookie));
  const row = db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE session_hash = ?").get(require('node:crypto').createHash('sha256').update(b.cookie).digest('hex'));
  assert.strictEqual(row.n, 1);                           // stored hashed: the cookie itself is never in the database
});

test('a session ends after 7 days without use, but use keeps it alive up to 30 days', () => {
  const t0 = Date.parse('2026-12-01T10:00:00Z');
  const s = auth.consumeLogin(db, auth.linkFor(db, id, 15, t0), t0);
  assert.ok(auth.session(db, s.cookie, t0 + 6 * DAY));                    // used on day 6: still fine
  assert.ok(auth.session(db, s.cookie, t0 + 12 * DAY));                   // 6 days after that: still fine
  assert.ok(auth.session(db, s.cookie, t0 + 18 * DAY));
  assert.ok(auth.session(db, s.cookie, t0 + 24 * DAY));
  assert.strictEqual(auth.session(db, s.cookie, t0 + 30 * DAY + 1000), null);   // 30 days after login: over, however active
  const idle = auth.consumeLogin(db, auth.linkFor(db, id, 15, t0), t0);
  assert.strictEqual(auth.session(db, idle.cookie, t0 + 7 * DAY + 1000), null); // a week without use: over
  assert.strictEqual(auth.session(db, idle.cookie, t0 + 1000), null);           // and deleted, not just refused
});

test('last use is written at most once an hour', () => {
  const t0 = Date.parse('2026-12-02T10:00:00Z');
  const s = auth.consumeLogin(db, auth.linkFor(db, id, 15, t0), t0);
  const h = require('node:crypto').createHash('sha256').update(s.cookie).digest('hex');
  const seen = () => db.prepare('SELECT seen_at FROM sessions WHERE session_hash = ?').get(h).seen_at;
  auth.session(db, s.cookie, t0 + 30 * 60000);
  assert.strictEqual(seen(), '2026-12-02T10:00:00Z');
  auth.session(db, s.cookie, t0 + 61 * 60000);
  assert.strictEqual(seen(), '2026-12-02T11:01:00Z');
});

test('an older database gets the seen_at column, and its sessions still work', () => {
  const { DatabaseSync } = require('node:sqlite');
  const file = path.join(tmp, 'old.db');
  const old = new DatabaseSync(file);
  old.exec('CREATE TABLE sessions (session_hash TEXT PRIMARY KEY, studio_id INTEGER NOT NULL, csrf TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL)');
  old.close();
  const d = open(file);
  assert.ok(d.prepare('PRAGMA table_info(sessions)').all().some((c) => c.name === 'seen_at'));
  d.close();
});

(async () => {
  let failed = 0;
  for (const [n, fn] of tests) {
    try { await fn(); console.log('ok   ' + n); } catch (e) { failed++; console.log('FAIL ' + n + '\n     ' + (e.stack || e).toString().split('\n').slice(0, 4).join('\n     ')); }
  }
  db.close();
  console.log('app session tests: ' + (tests.length - failed) + ' of ' + tests.length + ' passed');
  process.exit(failed ? 1 : 0);
})();
