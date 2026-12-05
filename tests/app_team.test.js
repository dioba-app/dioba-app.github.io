// Tests for the team, payouts and statements in the Dioba Sync web app. Run: node tests/app_team.test.js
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
const team = require('../app/lib/team');
const { createApp } = require('../app/server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-team-'));
secretLib.createSecretFile(path.join(tmp, 'secret.key'));
const secret = secretLib.loadSecret(path.join(tmp, 'secret.key'));
const db = open(path.join(tmp, 'team.db'));
const studioId = studios.addStudio(db, 'Moth Games', 'lead@moth.example');
const otherId = studios.addStudio(db, 'Other Studio', 'boss@other.example');
const myGame = db.prepare('SELECT id FROM games WHERE studio_id = ?').get(studioId).id;
const MYG = '/studio/games/' + myGame;

const mails = [];
let failFor = null;
const app = createApp({ db, secret, config: { baseUrl: 'http://localhost' },
  mail: async (m) => { if (failFor && m.to === failFor) throw new Error('mail down'); mails.push(m); }, log: { error: () => {} } });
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
function login(id) {
  const st = db.prepare('SELECT email FROM studios WHERE id = ?').get(id);
  const s = auth.consumeLogin(db, auth.requestLogin(db, st.email).token);
  const c = 'dioba_session=' + s.cookie;
  return { cookie: c, csrf: db.prepare('SELECT csrf FROM sessions WHERE studio_id = ? ORDER BY created_at DESC').get(id).csrf };
}
const msg = (r) => decodeURIComponent(String(r.headers.location || '')).replace(/\+/g, ' ');
const idOf = (name) => db.prepare('SELECT id FROM team_members WHERE studio_id = ? AND name = ?').get(studioId, name).id;

// Revenue the studio typed: July 4,000.00 and August 6,000.00
db.prepare('INSERT INTO revenue_months (game_id, studio_id, month, override_cents) VALUES (?, ?, ?, ?), (?, ?, ?, ?)').run(myGame, studioId, '2026-07', 400000, myGame, studioId, '2026-08', 600000);

const tests = [];
const test = (n, fn) => tests.push([n, fn]);
let me, them, anaLink;

test('team and payout pages need a login', async () => {
  for (const p of [MYG + '/team', MYG + '/payouts', MYG + '/payouts/2026-08']) {
    const r = await req('GET', p);
    assert.strictEqual(r.headers.location, '/studio/login', p);
  }
  me = login(studioId); them = login(otherId);
});

test('the deal and the team are saved, with checks on what was typed', async () => {
  let r = await req('POST', MYG + '/deal', { cookie: me.cookie, form: { csrf: me.csrf, advance: '5,000' } });
  assert.match(msg(r), /ok=Saved/);
  const add = (form) => req('POST', MYG + '/team/add', { cookie: me.cookie, form: Object.assign({ csrf: me.csrf }, form) });
  r = await add({ name: 'Ana', role: 'Composer', email: 'ana@example.com', share_pct: '10', starts: 'first', cap: '500' });
  assert.match(msg(r), /Added Ana/);
  await add({ name: 'Marko', role: 'Artist', email: 'Marko@Example.com', share_pct: '20', starts: 'after' });
  await add({ name: 'Iva', role: 'Co-developer', share_pct: '30', starts: 'after' });
  await add({ name: 'Luka', role: 'Sound', flat: '1500', flat_when: 'once' });
  r = await add({ name: 'Too much', share_pct: '150' });
  assert.match(msg(r), /err=/);
  r = await add({ name: 'Bad email', email: 'not-an-email' });
  assert.match(msg(r), /email for Bad email looks wrong/);
  r = await add({ name: '<script>alert(1)</script>', share_pct: '0' });
  const page = await req('GET', MYG + '/team', { cookie: me.cookie });
  assert.strictEqual(page.status, 200);
  assert.ok(!page.body.includes('<script>alert(1)</script>'));
  assert.match(page.body, /&lt;script&gt;/);
  assert.match(page.body, /shares add up to 60%/);
  assert.strictEqual(db.prepare('SELECT email FROM team_members WHERE name = ?').get('Marko').email, 'marko@example.com');
  await req('POST', MYG + '/team/' + idOf('<script>alert(1)</script>') + '/delete', { cookie: me.cookie, form: { csrf: me.csrf } });
});

test('payouts follow the engine: recoupment first, then shares, with a cap', async () => {
  const r = await req('GET', MYG + '/payouts', { cookie: me.cookie });
  // July: 4,000 all goes to recoupment (1,000 still to go); Ana gets 10% of all revenue = 400
  // August: 1,000 finishes recoupment, 5,000 left. Ana: 600 capped to the 100 left; Marko 20% = 1,000; Iva 30% = 1,500
  assert.match(r.body, /€400\.00/); assert.match(r.body, /€100\.00/);
  assert.match(r.body, /€1,000\.00/); assert.match(r.body, /€1,500\.00/);
  assert.match(r.body, /One-time flat fees paid upfront: Luka €1,500\.00/);
  const month = await req('GET', MYG + '/payouts/2026-08', { cookie: me.cookie });
  assert.match(month.body, /Send 2 statements/);                  // Ana and Marko have emails
  assert.match(month.body, /No email for Iva/);
});

test('another studio can\'t see or change this studio\'s people', async () => {
  const ana = idOf('Ana');
  let r = await req('POST', MYG + '/team/' + ana, { cookie: them.cookie, form: { csrf: them.csrf, name: 'Hacked', share_pct: '99' } });
  assert.match(msg(r), /isn't in your studio/);
  r = await req('POST', MYG + '/team/' + ana + '/delete', { cookie: them.cookie, form: { csrf: them.csrf } });
  assert.match(msg(r), /isn't in your studio/);
  r = await req('POST', MYG + '/payouts/2026-08/send', { cookie: them.cookie, form: { csrf: them.csrf, confirm: '1' } });
  assert.match(msg(r), /err=/);
  assert.strictEqual(db.prepare('SELECT name FROM team_members WHERE id = ?').get(ana).name, 'Ana');
  r = await req('GET', MYG + '/team', { cookie: them.cookie });
  assert.ok(!r.body.includes('ana@example.com'));
  assert.strictEqual(mails.length, 0);
});

test('sending needs the tick, emails a private link, and replies go to the studio', async () => {
  let r = await req('POST', MYG + '/payouts/2026-08/send', { cookie: me.cookie, form: { csrf: me.csrf } });
  assert.match(msg(r), /Tick/);
  assert.strictEqual(mails.length, 0);
  r = await req('POST', MYG + '/payouts/2026-08/send', { cookie: me.cookie, form: { csrf: me.csrf, confirm: '1' } });
  assert.match(msg(r), /Sent to Ana \(€100\.00\), Marko \(€1,000\.00\)/); assert.match(msg(r), /No email for Iva/);
  assert.strictEqual(mails.length, 2);
  const toAna = mails.find((m) => m.to === 'ana@example.com');
  assert.strictEqual(toAna.replyTo, 'lead@moth.example');
  assert.match(toAna.subject, /Moth Games: your statement for My game, August 2026/);
  assert.match(toAna.text, /€100\.00/);
  anaLink = toAna.text.match(/http:\/\/localhost(\/studio\/s\/[A-Za-z0-9_-]+)/)[1];
  r = await req('POST', MYG + '/payouts/2026-08/send', { cookie: me.cookie, form: { csrf: me.csrf, confirm: '1' } });
  assert.strictEqual(mails.length, 2);                              // nothing new, nothing sent twice
});

test('the private link shows only that person\'s sent statements, without a login', async () => {
  const r = await req('GET', anaLink);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers['referrer-policy'], 'no-referrer');
  assert.match(r.body, /Statements for Ana/); assert.match(r.body, /Aug 2026/); assert.match(r.body, /€100\.00/);
  assert.match(r.body, /Left before your cap of €500\.00/);
  assert.ok(!r.body.includes('Marko')); assert.ok(!r.body.includes('Iva')); assert.ok(!r.body.includes('Jul 2026'));
  assert.strictEqual((await req('GET', '/studio/s/' + 'x'.repeat(32))).status, 404);
  assert.ok(!/[A-Za-z0-9_-]{30,}/.test(db.prepare('SELECT link_hash FROM team_members WHERE name = ?').get('Ana').link_hash.replace(/[0-9a-f]{64}/, '')));
});

test('a later correction shows as changed, and only the changed statement is sent again', async () => {
  db.prepare('UPDATE revenue_months SET override_cents = 700000 WHERE studio_id = ? AND month = ?').run(studioId, '2026-08');
  let r = await req('GET', MYG + '/payouts/2026-08', { cookie: me.cookie });
  assert.match(r.body, /Changed since sent/); assert.match(r.body, /Sent: €1,000\.00/);
  assert.match(r.body, /Send 1 statement</);
  failFor = 'marko@example.com';
  r = await req('POST', MYG + '/payouts/2026-08/send', { cookie: me.cookie, form: { csrf: me.csrf, confirm: '1' } });
  assert.match(msg(r), /Couldn't email Marko/);
  assert.strictEqual(db.prepare('SELECT total_cents FROM statements WHERE member_id = ?').get(idOf('Marko')).total_cents, 100000);
  failFor = null;
  r = await req('POST', MYG + '/payouts/2026-08/send', { cookie: me.cookie, form: { csrf: me.csrf, confirm: '1' } });
  assert.match(msg(r), /Sent to Marko \(€1,200\.00, corrected\)\./);
  const last = mails[mails.length - 1];
  assert.strictEqual(last.to, 'marko@example.com');
  assert.match(last.text, /€1,200\.00/); assert.match(last.text, /replaces the statement sent earlier/);
});

test('statements are marked paid with a date and method, and can be undone', async () => {
  const marko = idOf('Marko'), iva = idOf('Iva');
  let r = await req('POST', MYG + '/payouts/2026-08/paid/' + iva, { cookie: me.cookie, form: { csrf: me.csrf, method: 'Cash' } });
  assert.match(msg(r), /Send the statement before/);
  r = await req('POST', MYG + '/payouts/2026-08/paid/' + marko, { cookie: me.cookie, form: { csrf: me.csrf, method: 'Bank transfer', paid_at: '2026-09-05' } });
  assert.match(msg(r), /Marked paid/);
  r = await req('POST', MYG + '/payouts/2026-08/paid/' + marko, { cookie: them.cookie, form: { csrf: them.csrf, undo: '1' } });
  assert.match(msg(r), /err=/);
  const link = mails[mails.length - 1].text.match(/http:\/\/localhost(\/studio\/s\/[A-Za-z0-9_-]+)/)[1];
  r = await req('GET', link);
  assert.match(r.body, /paid 2026-09-05/); assert.match(r.body, /Bank transfer/);
  r = await req('POST', MYG + '/payouts/2026-08/paid/' + marko, { cookie: me.cookie, form: { csrf: me.csrf, paid_at: '05/09/2026' } });
  assert.match(msg(r), /date must look like/);
  await req('POST', MYG + '/payouts/2026-08/paid/' + marko, { cookie: me.cookie, form: { csrf: me.csrf, undo: '1' } });
  assert.strictEqual(db.prepare('SELECT paid_at FROM statements WHERE member_id = ?').get(marko).paid_at, null);
});

test('a new link stops the old one; removing a person removes their statements', async () => {
  const ana = idOf('Ana');
  await req('POST', MYG + '/team/' + ana + '/link', { cookie: me.cookie, form: { csrf: me.csrf } });
  assert.strictEqual((await req('GET', anaLink)).status, 404);
  const page = await req('GET', MYG + '/team', { cookie: me.cookie });
  const fresh = page.body.match(/value="http:\/\/localhost(\/studio\/s\/[A-Za-z0-9_-]+)"/)[1];
  assert.strictEqual((await req('GET', fresh)).status, 200);
  await req('POST', MYG + '/team/' + ana + '/delete', { cookie: me.cookie, form: { csrf: me.csrf } });
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM statements WHERE member_id = ?').get(ana).n, 0);
  assert.strictEqual((await req('GET', fresh)).status, 404);
});


test('the Team page saves everyone at once: changes, a new person, a removal and recoupment, or nothing if a row is wrong', async () => {
  const before = team.list(db, myGame);
  assert.ok(before.length >= 2, 'needs two people');
  const [a, b] = before;
  const page = await req('GET', MYG + '/team', { cookie: me.cookie });
  assert.match(page.body, /action="\/studio\/games\/\d+\/team\/save"/);
  assert.strictEqual((page.body.match(/>Save team</g) || []).length, 1, 'one Save button');
  assert.doesNotMatch(page.body, />Save [^t<]/, 'no per-person Save');
  const form = { csrf: me.csrf, advance: '1000', 'name.new': 'Noor', 'email.new': 'noor@example.com', 'share_pct.new': '5', 'starts.new': 'first' };
  for (const m of before) Object.assign(form, { ['name.' + m.id]: m.name, ['email.' + m.id]: m.email, ['share_pct.' + m.id]: String(m.share_pct), ['starts.' + m.id]: m.starts });
  form['share_pct.' + a.id] = '12';
  form['remove.' + b.id] = '1';
  // A wrong row: nothing at all is saved
  let r = await req('POST', MYG + '/team/save', { cookie: me.cookie, form: Object.assign({}, form, { ['email.' + a.id]: 'nope' }) });
  assert.match(msg(r), /err=The email for .* looks wrong/);
  assert.strictEqual(team.list(db, myGame).length, before.length);
  assert.strictEqual(team.get(db, studioId, a.id).share_pct, a.share_pct);
  // All of it in one save
  r = await req('POST', MYG + '/team/save', { cookie: me.cookie, form });
  assert.match(msg(r), new RegExp('ok=Saved the team\\. Added Noor\\. Removed ' + b.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\.'));
  const after = team.list(db, myGame);
  assert.strictEqual(team.get(db, studioId, a.id).share_pct, 12);
  assert.strictEqual(team.get(db, studioId, b.id), null);
  assert.ok(after.some((m) => m.name === 'Noor' && m.email === 'noor@example.com'));
  assert.strictEqual(db.prepare('SELECT advance_cents FROM games WHERE id = ?').get(myGame).advance_cents, 100000);
  // Saving again with no changes says so
  const again = { csrf: me.csrf, advance: '1000' };
  for (const m of after) Object.assign(again, { ['name.' + m.id]: m.name, ['email.' + m.id]: m.email, ['share_pct.' + m.id]: String(m.share_pct), ['starts.' + m.id]: m.starts, ['flat_when.' + m.id]: m.flat_when,
    ['cap.' + m.id]: m.cap_cents == null ? '' : (m.cap_cents / 100).toFixed(2), ['flat.' + m.id]: m.flat_cents == null ? '' : (m.flat_cents / 100).toFixed(2), ['role.' + m.id]: m.role });
  if (db.prepare('SELECT recoup_flat FROM games WHERE id = ?').get(myGame).recoup_flat) again.recoup_flat = '1';
  assert.match(msg(await req('POST', MYG + '/team/save', { cookie: me.cookie, form: again })), /Nothing to save/);
  // Another studio can't save this team
  assert.notStrictEqual((await req('POST', MYG + '/team/save', { cookie: them.cookie, form: { csrf: them.csrf, 'name.new': 'Intruder' } })).status, 200);
  assert.ok(!team.list(db, myGame).some((m) => m.name === 'Intruder'));
});

test('deleting the studio deletes its team and statements', async () => {
  const r = await req('POST', '/studio/delete', { cookie: me.cookie, form: { csrf: me.csrf, confirm: 'DELETE' } });
  assert.match(r.body, /Everything is deleted/);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM team_members WHERE studio_id = ?').get(studioId).n, 0);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM statements WHERE studio_id = ?').get(studioId).n, 0);
});

server.listen(0, '127.0.0.1', async () => {
  base = 'http://127.0.0.1:' + server.address().port;
  let passed = 0;
  for (const [n, fn] of tests) {
    try { await fn(); passed++; } catch (e) { console.error('FAIL: ' + n + '\n', e); process.exitCode = 1; }
  }
  console.log('app team tests: ' + passed + ' of ' + tests.length + ' passed');
  server.close(); db.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* Windows file locks */ }
});
