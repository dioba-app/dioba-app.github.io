// Studio A's data can't be read or changed by studio B by changing the numbers in an address (IDOR), on any page
// or form of the web app: games, revenue, imports, team, payouts, statements, history, itch.io and Epic. Run: node tests/app_isolation.test.js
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
const games = require('../app/lib/games');
const revenue = require('../app/lib/revenue');
const team = require('../app/lib/team');
const imports = require('../app/lib/imports');
const payouts = require('../app/lib/payouts');
const stores = require('../app/lib/stores');
const epic = require('../app/lib/epic');
const { createApp } = require('../app/server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-idor-'));
secretLib.createSecretFile(path.join(tmp, 'secret.key'));
const secret = secretLib.loadSecret(path.join(tmp, 'secret.key'));
const db = open(path.join(tmp, 'idor.db'));
const mails = [];
const server = http.createServer(createApp({ db, secret, config: { baseUrl: 'http://localhost' }, mail: async (m) => { mails.push(m); }, log: { error: () => {} } }));

// Studio A: a game with revenue, a person, a confirmed import, a draft import and a sent statement
const A = studios.addStudio(db, 'Alpha Games', 'a@alpha.games');
const gA = games.list(db, A)[0];
revenue.addMonth(db, gA, '2026-08', '1000');
team.add(db, gA, { name: 'Ana Secret', role: 'Composer', email: 'ana@alpha.games', share_pct: '10', starts: 'first' });
const memberA = db.prepare('SELECT id FROM team_members WHERE studio_id = ?').get(A).id;
const csv = Buffer.from('date,amount\n2026-07-03,500\n');
const confirmed = imports.createDraft(db, gA, 'Alphastore', 'a.csv', csv);
imports.confirm(db, gA, imports.getDraft(db, gA, confirmed), imports.options(imports.parse(csv.toString()), { date_col: 0, amount_col: 1 }));
const importA = db.prepare('SELECT id FROM imports WHERE studio_id = ?').get(A).id;
const draftA = imports.createDraft(db, gA, 'Epic', 'b.csv', csv);
// A's itch.io key, snapshot and synced sales, an Epic import and draft, and its game's product choice
stores.setKey(db, secret, A, 'itch', 'alphaItchKey0123456789secret');
db.prepare("INSERT INTO itch_snapshots (studio_id, itch_game_id, taken_on, title, earnings, purchases) VALUES (?, '77', '2026-08-01', 'Alpha Secret Product', '{\"USD\":123456}', 9)").run(A);
db.prepare("INSERT INTO store_sales (studio_id, store, date, product_id, product_name, currency, net4, gross4) VALUES (?, 'itch', '2026-08-02', '77', 'Alpha Secret Product', 'USD', 4440000, 4440000)").run(A);
const epicCsv = Buffer.from('Date,Offer Name,Offer ID,Net Revenue (USD)\n2026-08-03,Alpha Epic Secret,offA,321.00\n');
const epicImportA = epic.confirm(db, A, epic.createDraft(db, A, 'alpha-epic.csv', epicCsv), null, 'a@alpha.games').id;
const epicDraftA = epic.createDraft(db, A, 'alpha-epic2.csv', epicCsv);
stores.setGameProducts(db, gA, 'itch', ['77']);

// Studio B, logged in, with its own game
const B = studios.addStudio(db, 'Beta Games', 'b@beta.games');
const gB = games.list(db, B)[0];

const tables = ['games', 'revenue_months', 'team_members', 'imports', 'import_months', 'import_drafts', 'statements', 'history', 'studio_settings',
  'store_keys', 'store_imports', 'store_drafts', 'store_sales', 'itch_snapshots', 'game_products'];
function snapshotA() {
  const out = {};
  for (const t of tables) {
    const cols = db.prepare('PRAGMA table_info(' + t + ')').all().map((c) => c.name);
    if (!cols.length) continue;
    const where = cols.includes('studio_id') ? 'studio_id = ' + A : cols.includes('import_id') ? 'import_id IN (SELECT id FROM imports WHERE studio_id = ' + A + ')' : null;
    if (where) out[t] = JSON.stringify(db.prepare('SELECT * FROM ' + t + ' WHERE ' + where + ' ORDER BY rowid').all());
  }
  return out;
}

let base, b;
function req(method, p, { form, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const data = form ? new URLSearchParams(form).toString() : null;
    const r = http.request(base + p, { method, headers: Object.assign({}, data ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(data) } : {}, cookie ? { Cookie: cookie } : {}) }, (res) => {
      let body = ''; res.on('data', (c) => { body += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
const msg = (r) => decodeURIComponent(String(r.headers.location || '')).replace(/\+/g, ' ');
const secretsOfA = ['Alpha Games', 'Ana Secret', 'ana@alpha.games', 'a@alpha.games', 'Alphastore', '1,000.00', '500.00',
  'Alpha Secret Product', 'Alpha Epic Secret', 'alpha-epic', '1,234.56', '444.00', '321.00', 'cret'];

const tests = [];
const test = (n, fn) => tests.push([n, fn]);

test('setup: studio A has data, studio B is logged in', async () => {
  const s = auth.consumeLogin(db, auth.linkFor(db, B));
  b = { cookie: 'dioba_session=' + s.cookie, csrf: db.prepare('SELECT csrf FROM sessions WHERE studio_id = ?').get(B).csrf };
  assert.ok(db.prepare('SELECT 1 FROM statements WHERE studio_id = ?').get(A) === undefined);
  await payouts.sendMonth(db, secret, gA, '2026-08', { baseUrl: 'http://localhost', send: async () => {}, studio: studios.listStudios ? { id: A, name: 'Alpha Games', email: 'a@alpha.games' } : null });
  assert.ok(db.prepare('SELECT 1 FROM statements WHERE studio_id = ?').get(A), 'A has a sent statement');
});

test("B can't open any of A's pages", async () => {
  const G = '/studio/games/' + gA.id;
  for (const p of [G, G + '/team', G + '/payouts', G + '/payouts/2026-08', G + '/history', G + '/import/' + draftA]) {
    const r = await req('GET', p, { cookie: b.cookie });
    assert.strictEqual(r.status, 404, p);
    for (const s of secretsOfA) assert.ok(!r.body.includes(s), p + ' shows ' + s);
  }
  for (const p of ['/studio/', '/studio/history', '/studio/games/' + gB.id]) {
    const r = await req('GET', p, { cookie: b.cookie });
    for (const s of secretsOfA) assert.ok(!r.body.includes(s), p + ' shows ' + s);
  }
  // A's Epic draft, by its number: B is sent back to its own studio, with nothing of A's
  const r = await req('GET', '/studio/epic/drafts/' + epicDraftA, { cookie: b.cookie });
  assert.strictEqual(r.status, 303);
  assert.match(msg(r), /upload has expired/);
});

test("B can't use, delete or import A's itch.io and Epic data", async () => {
  const before = snapshotA();
  const cases = [
    ['/studio/epic/drafts/' + epicDraftA + '/confirm', {}, /upload has expired/],
    ['/studio/epic/imports/' + epicImportA + '/delete', {}, /isn't in your studio/],
    ['/studio/games/' + gA.id + '/products', { itch_sent: '1', itch_product: '77', itch_cut_pct: '50' }, /That game isn't in your studio/],
    ['/studio/itch/sync', {}, /Connect itch.io first/],
    ['/studio/itch/disconnect', { delete_data: '1' }, /ok=|err=/],                  // B's own (empty) data only
    ['/studio/games/' + gB.id + '/products', { itch_sent: '1', itch_product: '77' }, /ok=/]
  ];
  for (const [p, f, re] of cases) {
    const r = await req('POST', p, { cookie: b.cookie, form: Object.assign({ csrf: b.csrf }, f) });
    assert.match(msg(r), re, p + ' ' + msg(r));
  }
  assert.deepStrictEqual(snapshotA(), before);
  assert.deepStrictEqual(stores.gameProducts(db, gB).itch, null, "A's product id can't be given to B's game");
  assert.strictEqual(stores.getKey(db, secret, A, 'itch'), 'alphaItchKey0123456789secret');
});

test("B can't change A's game through any form", async () => {
  const before = snapshotA();
  const G = '/studio/games/' + gA.id;
  const forms = [
    [G + '/settings', { steam_cut_pct: '50' }], [G + '/rename', { name: 'Hacked' }], [G + '/delete', { confirm: 'My game' }],
    [G + '/revenue/add', { month: '2026-09', amount: '99' }], [G + '/revenue/2026-08', { override: '1' }],
    [G + '/import/' + draftA + '/preview', { date_col: '0', amount_col: '1' }], [G + '/import/' + draftA + '/confirm', { date_col: '0', amount_col: '1' }],
    [G + '/imports/' + importA + '/delete', {}], [G + '/deal', { advance: '1' }], [G + '/team/add', { name: 'Mallory', share_pct: '50' }],
    [G + '/team/' + memberA, { name: 'Hacked', share_pct: '99' }], [G + '/team/' + memberA + '/link', {}], [G + '/team/' + memberA + '/delete', {}],
    [G + '/payouts/2026-08/send', { confirm: '1' }], [G + '/payouts/2026-08/paid/' + memberA, {}]
  ];
  for (const [p, f] of forms) {
    const r = await req('POST', p, { cookie: b.cookie, form: Object.assign({ csrf: b.csrf }, f) });
    assert.strictEqual(r.status, 303, p);
    assert.match(msg(r), /err=That game isn't in your studio/, p);
  }
  assert.deepStrictEqual(snapshotA(), before);
});

test("B can't reach A's people, imports or drafts through B's own game", async () => {
  const before = snapshotA();
  const G = '/studio/games/' + gB.id;
  const cases = [
    [G + '/team/' + memberA, { name: 'Hacked', share_pct: '99' }, /isn't on this game's team/],
    [G + '/team/' + memberA + '/link', {}, /isn't on this game's team/],
    [G + '/team/' + memberA + '/delete', {}, /isn't on this game's team/],
    [G + '/imports/' + importA + '/delete', {}, /err=/],
    [G + '/import/' + draftA + '/confirm', { date_col: '0', amount_col: '1' }, /upload has expired/],
    [G + '/payouts/2026-08/paid/' + memberA, {}, /err=/]
  ];
  for (const [p, f, re] of cases) {
    const r = await req('POST', p, { cookie: b.cookie, form: Object.assign({ csrf: b.csrf }, f) });
    assert.match(msg(r), re, p);
  }
  const r = await req('GET', G + '/import/' + draftA, { cookie: b.cookie });
  assert.ok(!r.body.includes('Epic'), "A's draft shown inside B's game");
  assert.deepStrictEqual(snapshotA(), before);
  assert.strictEqual(mails.length, 0, 'nothing was emailed to A\'s people');
});

test("B's session and CSRF token don't work as A, and a token from one session doesn't work in another", async () => {
  const s = auth.consumeLogin(db, auth.linkFor(db, A));
  const a = { cookie: 'dioba_session=' + s.cookie };
  const r = await req('POST', '/studio/games/' + gA.id + '/rename', { cookie: a.cookie, form: { csrf: b.csrf, name: 'Hacked' } });
  assert.strictEqual(r.status, 403);
  assert.notStrictEqual(games.get(db, A, gA.id).name, 'Hacked');
});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  let failed = 0;
  for (const [n, fn] of tests) {
    try { await fn(); console.log('ok   ' + n); } catch (e) { failed++; console.log('FAIL ' + n + '\n     ' + (e.stack || e).toString().split('\n').slice(0, 4).join('\n     ')); }
  }
  server.close(); db.close();
  console.log('app isolation tests: ' + (tests.length - failed) + ' of ' + tests.length + ' passed');
  process.exit(failed ? 1 : 0);
})();
