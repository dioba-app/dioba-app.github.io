// Tests for several people per studio: the owner invites editors and viewers, viewers change nothing, removed people
// are logged out at once, and History shows who changed what. Run: node tests/app_people.test.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { open } = require('../app/lib/db');
const secretLib = require('../app/lib/secret');
const studios = require('../app/lib/studios');
const auth = require('../app/lib/auth');
const games = require('../app/lib/games');
const team = require('../app/lib/team');
const { createApp } = require('../app/server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-people-'));
secretLib.createSecretFile(path.join(tmp, 'secret.key'));
const secret = secretLib.loadSecret(path.join(tmp, 'secret.key'));
const db = open(path.join(tmp, 'p.db'));
const mails = [];
const server = http.createServer(createApp({ db, secret, config: { baseUrl: 'http://localhost' }, mail: async (m) => { mails.push(m); }, log: { error: () => {} } }));

const A = studios.addStudio(db, 'Moth Games', 'lead@moth.games');
const gA = games.list(db, A)[0];
db.prepare('INSERT INTO revenue_months (game_id, studio_id, month, override_cents) VALUES (?, ?, ?, ?)').run(gA.id, A, '2026-08', 100000);
team.add(db, games.get(db, A, gA.id), { name: 'Ana', email: 'ana@moth.games', share_pct: '10', starts: 'first' });
const B = studios.addStudio(db, 'Fern Games', 'hi@fern.games');

let base;
function req(method, p, { form, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const data = form ? new URLSearchParams(form).toString() : null;
    const r = http.request(base + p, { method, headers: Object.assign({}, data ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(data) } : {}, cookie ? { Cookie: cookie } : {}) }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
const msg = (r) => decodeURIComponent(String(r.headers.location || '')).replace(/\+/g, ' ');
const csrfOf = (h) => (h.match(/name="csrf" value="([^"]+)"/) || [])[1];
async function loginWith(token) {
  const r = await req('POST', '/studio/auth', { form: { token } });
  assert.strictEqual(r.status, 303, 'login works');
  const cookie = r.headers['set-cookie'][0].split(';')[0];
  return { cookie, csrf: csrfOf((await req('GET', '/studio/', { cookie })).body) };
}
const tokenIn = (mail) => mail.text.match(/token=([A-Za-z0-9_-]+)/)[1];
const G = '/studio/games/' + gA.id;

const tests = [];
const test = (n, fn) => tests.push([n, fn]);
let owner, editor, viewer;

test('every studio has its owner: the email it was made for', async () => {
  owner = await loginWith(auth.linkFor(db, A));
  const home = await req('GET', '/studio/settings', { cookie: owner.cookie });
  assert.match(home.body, /<h2>People<\/h2>/);
  assert.match((await req('GET', '/studio/', { cookie: owner.cookie })).body, /href="\/studio\/settings"/);
  assert.strictEqual((await req('GET', '/studio/settings')).headers.location, '/studio/login');   // logged out: log in first
  assert.match(home.body, /lead@moth\.games <span class="muted">\(you\)<\/span><\/td><td class="l">Owner/);
  assert.match(home.body, /action="\/studio\/people\/invite"/);
});

test('the owner invites an editor and a viewer; each gets an email with their own login link', async () => {
  let r = await req('POST', '/studio/people/invite', { cookie: owner.cookie, form: { csrf: owner.csrf, email: ' Sam@Moth.Games ', role: 'editor' } });
  assert.match(msg(r), /Invited sam@moth\.games as editor/);
  r = await req('POST', '/studio/people/invite', { cookie: owner.cookie, form: { csrf: owner.csrf, email: 'books@publisher.example.org', role: 'viewer' } });
  assert.match(msg(r), /as viewer/);
  assert.strictEqual(mails.length, 2);
  assert.strictEqual(mails[0].to, 'sam@moth.games'); assert.strictEqual(mails[0].replyTo, 'lead@moth.games');
  assert.match(mails[0].subject, /lead@moth\.games invited you to Moth Games on Dioba Sync/);
  assert.match(mails[1].text, /as a viewer, you can't change anything/);
  editor = await loginWith(tokenIn(mails[0]));
  viewer = await loginWith(tokenIn(mails[1]));
});

test('no duplicates, no addresses that already have a login, no made-up roles', async () => {
  for (const [email, role, re] of [['sam@moth.games', 'viewer', /already has a Dioba Sync login/], ['hi@fern.games', 'editor', /already has a Dioba Sync login/],
    ['x@moth.games', 'owner', /Choose Editor or Viewer/], ['nope', 'editor', /looks wrong/]]) {
    const r = await req('POST', '/studio/people/invite', { cookie: owner.cookie, form: { csrf: owner.csrf, email, role } });
    assert.match(msg(r), re, email);
  }
});

test('an editor changes things, and History shows who did it; but can\'t manage people or delete the studio', async () => {
  let r = await req('POST', G + '/revenue/add', { cookie: editor.cookie, form: { csrf: editor.csrf, month: '2026-09', amount: '500' } });
  assert.doesNotMatch(msg(r), /err=/);
  assert.ok(db.prepare("SELECT 1 FROM revenue_months WHERE game_id = ? AND month = '2026-09'").get(gA.id));
  assert.strictEqual(db.prepare('SELECT who FROM history WHERE studio_id = ? ORDER BY id DESC LIMIT 1').get(A).who, 'sam@moth.games');
  assert.match((await req('GET', '/studio/', { cookie: editor.cookie })).body, /Logged in as sam@moth\.games \(editor\)/);
  const home = await req('GET', '/studio/settings', { cookie: editor.cookie });
  assert.doesNotMatch(home.body, /action="\/studio\/people\/invite"/);
  assert.doesNotMatch(home.body, /Delete everything/);
  r = await req('POST', '/studio/people/invite', { cookie: editor.cookie, form: { csrf: editor.csrf, email: 'friend@x.games', role: 'editor' } });
  assert.match(msg(r), /Only the owner of Moth Games can do that/);
  r = await req('POST', '/studio/delete', { cookie: editor.cookie, form: { csrf: editor.csrf, confirm: 'DELETE' } });
  assert.match(msg(r), /Only the owner/);
  assert.ok(db.prepare('SELECT 1 FROM studios WHERE id = ?').get(A));
});

test('a viewer sees everything except private links, and every change is refused', async () => {
  for (const p of ['/studio/', G, G + '/team', G + '/payouts', G + '/payouts/2026-08', '/studio/history']) {
    const r = await req('GET', p, { cookie: viewer.cookie });
    assert.strictEqual(r.status, 200, p);
    assert.match(r.body, /<main class="app viewonly">/, p);
    assert.match(r.body, /View only/, p);
    assert.match(r.body, /<fieldset class="viewonly" disabled>/, p);   // every field read-only, even ones tied to a form by form="..."
  }
  // a statement was sent by the owner earlier? make sure links exist for the owner, not for the viewer
  await req('POST', G + '/payouts/2026-08/send', { cookie: owner.cookie, form: { csrf: owner.csrf, confirm: '1' } });
  assert.match((await req('GET', G + '/team', { cookie: owner.cookie })).body, /\/studio\/s\/[A-Za-z0-9_-]{20,}/);
  assert.doesNotMatch((await req('GET', G + '/team', { cookie: viewer.cookie })).body, /\/studio\/s\/[A-Za-z0-9_-]{20,}/);
  const before = JSON.stringify([db.prepare('SELECT * FROM revenue_months WHERE studio_id = ?').all(A), db.prepare('SELECT * FROM team_members WHERE studio_id = ?').all(A), db.prepare('SELECT * FROM games WHERE studio_id = ?').all(A)]);
  const mailsBefore = mails.length;
  for (const [p, f] of [[G + '/revenue/add', { month: '2026-10', amount: '9' }], [G + '/rename', { name: 'Hacked' }], [G + '/team/add', { name: 'Mallory', share_pct: '50' }],
    [G + '/payouts/2026-08/send', { confirm: '1' }], ['/studio/currency', { currency: '$' }], ['/studio/games/add', { name: 'X' }], ['/studio/delete', { confirm: 'DELETE' }],
    ['/studio/people/invite', { email: 'y@y.games', role: 'editor' }]]) {
    const r = await req('POST', p, { cookie: viewer.cookie, form: Object.assign({ csrf: viewer.csrf }, f) });
    assert.match(msg(r), /only its editors and owner can change things/, p);
  }
  assert.strictEqual(JSON.stringify([db.prepare('SELECT * FROM revenue_months WHERE studio_id = ?').all(A), db.prepare('SELECT * FROM team_members WHERE studio_id = ?').all(A), db.prepare('SELECT * FROM games WHERE studio_id = ?').all(A)]), before);
  assert.strictEqual(mails.length, mailsBefore);
  const out = await req('POST', '/studio/logout', { cookie: viewer.cookie, form: { csrf: viewer.csrf } });
  assert.strictEqual(out.headers.location, '/studio/login');            // logging out still works
});

test('viewers log in with their own email like everyone else', async () => {
  mails.length = 0;
  await req('POST', '/studio/login', { form: { email: 'books@publisher.example.org' } });
  assert.strictEqual(mails.length, 1);
  viewer = await loginWith(tokenIn(mails[0]));
  assert.match((await req('GET', '/studio/', { cookie: viewer.cookie })).body, /Logged in as books@publisher\.example\.org \(viewer/);
});

test('the owner changes a role and removes someone: they\'re logged out at once', async () => {
  const sam = db.prepare("SELECT id FROM studio_people WHERE email = 'sam@moth.games'").get().id;
  const books = db.prepare("SELECT id FROM studio_people WHERE email = 'books@publisher.example.org'").get().id;
  let r = await req('POST', '/studio/people/' + books + '/role', { cookie: owner.cookie, form: { csrf: owner.csrf, role: 'editor' } });
  assert.match(msg(r), /is now editor/);
  assert.doesNotMatch((await req('GET', '/studio/', { cookie: viewer.cookie })).body, /<main class="app viewonly">/);   // takes effect at once
  r = await req('POST', '/studio/people/' + sam + '/remove', { cookie: owner.cookie, form: { csrf: owner.csrf } });
  assert.match(msg(r), /Removed sam@moth\.games/);
  assert.strictEqual((await req('GET', '/studio/', { cookie: editor.cookie })).status, 303);       // logged out
  const ownerId = db.prepare("SELECT id FROM studio_people WHERE studio_id = ? AND role = 'owner'").get(A).id;
  r = await req('POST', '/studio/people/' + ownerId + '/remove', { cookie: owner.cookie, form: { csrf: owner.csrf } });
  assert.match(msg(r), /owner can't be removed/);
  r = await req('POST', '/studio/people/' + ownerId + '/role', { cookie: owner.cookie, form: { csrf: owner.csrf, role: 'viewer' } });
  assert.match(msg(r), /owner's role can't be changed/);
  const hist = db.prepare('SELECT what FROM history WHERE studio_id = ?').all(A).map((h) => h.what).join('\n');
  for (const t of ['Person invited: sam@moth.games', 'Role changed: books@publisher.example.org', 'Person removed: sam@moth.games']) assert.ok(hist.includes(t), t);
});

test("an owner can't touch another studio's people", async () => {
  const fernOwner = db.prepare("SELECT id FROM studio_people WHERE studio_id = ? AND role = 'owner'").get(B).id;
  db.prepare("INSERT INTO studio_people (studio_id, email, role, created_at) VALUES (?, 'ed@fern.games', 'editor', '2026-12-01T00:00:00Z')").run(B);
  const fernEd = db.prepare("SELECT id FROM studio_people WHERE email = 'ed@fern.games'").get().id;
  for (const id of [fernOwner, fernEd]) {
    let r = await req('POST', '/studio/people/' + id + '/remove', { cookie: owner.cookie, form: { csrf: owner.csrf } });
    assert.match(msg(r), /isn't in this studio/);
    r = await req('POST', '/studio/people/' + id + '/role', { cookie: owner.cookie, form: { csrf: owner.csrf, role: 'viewer' } });
    assert.match(msg(r), /isn't in this studio/);
  }
  assert.strictEqual(db.prepare('SELECT role FROM studio_people WHERE id = ?').get(fernEd).role, 'editor');
});

test('an older database gets an owner for every studio, and its sessions keep working', () => {
  const file = path.join(tmp, 'old.db');
  const old = new DatabaseSync(file);
  old.exec("CREATE TABLE studios (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL); INSERT INTO studios VALUES (1, 'Old', 'old@x.games', '2026-01-01T00:00:00Z')");
  old.exec("CREATE TABLE sessions (session_hash TEXT PRIMARY KEY, studio_id INTEGER NOT NULL, csrf TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL)");
  const cookie = 'c'.repeat(43), h = require('node:crypto').createHash('sha256').update(cookie).digest('hex');
  old.prepare("INSERT INTO sessions VALUES (?, 1, 'x', ?, ?)").run(h, new Date().toISOString(), new Date(Date.now() + 86400e3).toISOString());
  old.close();
  const d = open(file);
  assert.deepStrictEqual({ ...d.prepare('SELECT studio_id, email, role FROM studio_people').get() }, { studio_id: 1, email: 'old@x.games', role: 'owner' });
  const s = auth.session(d, cookie);
  assert.ok(s && s.personId === d.prepare('SELECT id FROM studio_people').get().id, 'an old session is the owner');
  d.close();
});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  let failed = 0;
  for (const [n, fn] of tests) {
    try { await fn(); console.log('ok   ' + n); } catch (e) { failed++; console.log('FAIL ' + n + '\n     ' + (e.stack || e).toString().split('\n').slice(0, 4).join('\n     ')); }
  }
  server.close(); db.close();
  console.log('app people tests: ' + (tests.length - failed) + ' of ' + tests.length + ' passed');
  process.exit(failed ? 1 : 0);
})();
