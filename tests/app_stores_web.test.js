// Tests for itch.io and the Epic Games Store in the web app (app/server.js, lib/pages-stores.js, lib/revenue.js):
// connecting itch.io with a key, syncing, disconnecting, Epic imports, a game's store columns, cuts and products.
// Run: node tests/app_stores_web.test.js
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
const people = require('../app/lib/people');
const revenue = require('../app/lib/revenue');
const imports = require('../app/lib/imports');
const stores = require('../app/lib/stores');
const itch = require('../app/lib/itch');
const epic = require('../app/lib/epic');
const demo = require('../app/lib/demo');
const { createApp } = require('../app/server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-stores-'));
secretLib.createSecretFile(path.join(tmp, 'secret.key'));
const secret = secretLib.loadSecret(path.join(tmp, 'secret.key'));
const db = open(path.join(tmp, 'stores.db'));
const S = studios.addStudio(db, 'Moth Games', 'lead@moth.example');
const game = () => games.list(db, S)[0];
const G = '/studio/games/' + game().id;
const today = new Date().toISOString().slice(0, 10), thisMonth = today.slice(0, 7);

// A fake itch.io: only GOOD works; every call is recorded
const GOOD = 'GoodItchKey0123456789abcdefWXYZ', BAD = 'BadItchKey0123456789abcdefQQQQ';
const itchState = { games: [{ id: 11, title: 'Moth Quest', earnings: [{ currency: 'USD', amount: 10000 }], purchases_count: 10 }], calls: [] };
const fakeItch = async (p, key) => {
  itchState.calls.push(p);
  if (key !== GOOD) throw new Error(itch.BAD_KEY);
  return { games: itchState.games };
};
const errors = [];
const server = http.createServer(createApp({ db, secret, config: { baseUrl: 'http://localhost' }, itchFetch: fakeItch, mail: async () => {}, log: { error: (e) => errors.push(String(e && e.message || e)), info: () => {} } }));

let base;
function req(method, p, { form, cookie, body, type } = {}) {
  return new Promise((resolve, reject) => {
    const data = form ? Buffer.from(new URLSearchParams(form).toString()) : body || null;
    const headers = Object.assign({}, data ? { 'Content-Type': type || 'application/x-www-form-urlencoded', 'Content-Length': data.length } : {}, cookie ? { Cookie: cookie } : {});
    const r = http.request(base + p, { method, headers }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
const msg = (r) => decodeURIComponent(String(r.headers.location || '')).replace(/\+/g, ' ');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what) {
  for (let i = 0; i < 100; i++) { if (fn()) return; await wait(20); }
  throw new Error('Timed out waiting for ' + what);
}
/** Logs a person in (the owner without personId) and reads the form token from the studio page. */
async function login(studioId, personId) {
  const s = auth.consumeLogin(db, auth.linkFor(db, studioId, 15, Date.now(), personId));
  const who = { cookie: 'dioba_session=' + s.cookie };
  who.csrf = ((await req('GET', '/studio/', { cookie: who.cookie })).body.match(/name="csrf" value="([^"]+)"/) || [])[1];
  return who;
}
function upload(p, who, name, text) {
  const b = '----diobaTest' + Math.random().toString(16).slice(2);
  const body = Buffer.concat([Buffer.from('--' + b + '\r\nContent-Disposition: form-data; name="csrf"\r\n\r\n' + who.csrf + '\r\n' +
    '--' + b + '\r\nContent-Disposition: form-data; name="file"; filename="' + name + '"\r\nContent-Type: text/csv\r\n\r\n'), Buffer.from(text), Buffer.from('\r\n--' + b + '--\r\n')]);
  return req('POST', p, { cookie: who.cookie, body, type: 'multipart/form-data; boundary=' + b });
}
const post = (who, p, f = {}) => req('POST', p, { cookie: who.cookie, form: Object.assign({ csrf: who.csrf }, f) });
const monthRow = (m) => revenue.rows(db, game()).find((r) => r.month === m) || {};

const EPIC_CSV = 'Date,Offer Name,Offer ID,Country,Units Sold,Gross Revenue (USD),Net Revenue (USD)\n' +
  '2026-11-03,Moth Quest,offMQ,DE,3,30.00,24.00\n2026-11-04,Other Game,offOG,US,1,10.00,8.00\n2026-11-05,Moth Quest,offMQ,FR,1,10.00,8.00\n';

const tests = [];
const test = (n, fn) => tests.push([n, fn]);
let owner, viewer;

test('setup: the owner and a viewer are logged in; the studio page offers both stores', async () => {
  owner = await login(S);
  const v = people.invite(db, S, { email: 'books@publisher.example', role: 'viewer' }, 'lead@moth.example');
  viewer = await login(S, v.id);
  assert.ok(owner.csrf && viewer.csrf);
  const r = await req('GET', '/studio/', { cookie: owner.cookie });
  assert.match(r.body, /Connect itch\.io/);
  assert.match(r.body, /<input class="input" type="password" name="key" required autocomplete="off"/);
  assert.match(r.body, /Epic Games Store/);
  assert.match(r.body, /Store Reports &gt; Sales Reports/);
  assert.match(r.body, /action="\/studio\/epic\/upload" enctype="multipart\/form-data"/);
  assert.ok(!/<script>|\son[a-z]+=/i.test(r.body), 'no inline scripts or on* handlers');
});

test('a key itch.io refuses is not saved, and the message says so in plain words', async () => {
  let r = await post(owner, '/studio/itch/key', { key: BAD });
  assert.match(msg(r), /err=itch\.io didn't accept the key\. .* Nothing was saved\./);
  assert.ok(!msg(r).includes(BAD), 'the key is not echoed back');
  r = await post(owner, '/studio/itch/key', { key: 'short' });
  assert.match(msg(r), /doesn't look like an itch\.io API key/);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM store_keys').get().n, 0);
  assert.ok(!errors.join(' ').includes(BAD), 'not in the logs');
});

test('a good key is checked, saved encrypted and only its hint is shown; the first sync is the baseline', async () => {
  const r = await post(owner, '/studio/itch/key', { key: GOOD });
  assert.match(msg(r), /ok=itch\.io is connected \(1 game found\)/);
  assert.ok(!msg(r).includes(GOOD));
  const row = db.prepare('SELECT * FROM store_keys WHERE studio_id = ?').get(S);
  assert.ok(row && !row.key_enc.includes(GOOD) && row.key_hint === 'WXYZ', 'stored encrypted with a 4-character hint');
  assert.strictEqual(stores.getKey(db, secret, S, 'itch'), GOOD);
  await until(() => { const k = stores.keyInfo(db, S, 'itch'); return k.last_ok_at && !k.running_since; }, 'the first sync');
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM store_sales WHERE studio_id = ? AND store = 'itch'").get(S).n, 0, 'the baseline has no sales');
  assert.strictEqual(stores.keyInfo(db, S, 'itch').last_error, null);
  await wait(50);                                                       // the "Syncing…" flag clears just after the sync
  const home = await req('GET', '/studio/', { cookie: owner.cookie });
  assert.match(home.body, /<span class="status ok"><i><\/i>Connected<\/span>/);
  assert.match(home.body, /Key ending in <code>WXYZ<\/code>/);
  assert.match(home.body, /Lifetime earnings on itch\.io before Dioba started counting \([\d-]+\): \$100\.00 from 10 purchase/);
  const hist = await req('GET', '/studio/history', { cookie: owner.cookie });
  assert.match(hist.body, /itch\.io connected/);
  for (const page of [home.body, hist.body]) assert.ok(!page.includes(GOOD) && !page.includes(GOOD.slice(0, 12)), 'the key is never in a page');
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM history').all()).includes(GOOD));
  assert.ok(!errors.join(' ').includes(GOOD));
});

test('Sync now counts what grew since the last snapshot as today\'s sales', async () => {
  db.prepare("UPDATE itch_snapshots SET taken_on = '2026-11-01' WHERE studio_id = ?").run(S);   // as if the baseline was taken earlier
  itchState.games[0].earnings = [{ currency: 'USD', amount: 15000 }];
  itchState.games[0].purchases_count = 15;
  const before = stores.keyInfo(db, S, 'itch').last_ok_at;
  const r = await post(owner, '/studio/itch/sync');
  assert.match(msg(r), /ok=itch\.io sync started/);
  await until(() => { const k = stores.keyInfo(db, S, 'itch'); return !k.running_since && db.prepare("SELECT 1 FROM store_sales WHERE studio_id = ? AND store = 'itch'").get(S); }, 'the sync');
  const s = db.prepare("SELECT * FROM store_sales WHERE studio_id = ? AND store = 'itch'").get(S);
  assert.strictEqual(s.date, today); assert.strictEqual(s.net4, 500000); assert.strictEqual(s.net_units, 5);
  assert.ok(stores.keyInfo(db, S, 'itch').last_ok_at >= before);
});

test('the game page shows an itch.io column, and revenue takes off the game\'s cut and uses its rate', async () => {
  let r = await req('GET', G, { cookie: owner.cookie });
  assert.match(r.body, /<th>itch\.io<\/th>/);
  assert.ok(!/<th>Epic<\/th>/.test(r.body), 'no Epic column without Epic sales');
  assert.match(r.body, /€45\.00/);                                     // $50 less itch.io's 10%, rate 1
  assert.strictEqual(monthRow(thisMonth).itchCents, 4500);
  assert.strictEqual(monthRow(thisMonth).receivedCents, 4500);
  r = await post(owner, G + '/settings', { usd_rate: '0.5' });
  assert.match(msg(r), /Settings saved/);
  r = await post(owner, G + '/products', { itch_sent: '1', itch_cut_pct: '20' });
  assert.match(msg(r), /ok=Stores saved/);
  assert.strictEqual(monthRow(thisMonth).itchCents, 2000);            // $50 x 0.8 x 0.5
  r = await post(owner, G + '/products', { itch_sent: '1', itch_cut_pct: '120' });
  assert.match(msg(r), /err=itch\.io's cut must be a number from 0 to 100\. Nothing was saved/);
  assert.strictEqual(games.get(db, S, game().id).itch_cut_pct, 20);
  r = await req('GET', G, { cookie: owner.cookie });
  assert.match(r.body, /<section class="panel edit-only" id="stores"/);
  assert.match(r.body, /name="itch_cut_pct" value="20"/);
});

test('Epic: upload, preview, fix the columns, confirm, and the import is listed', async () => {
  let r = await upload('/studio/epic/upload', owner, 'epic-nov.csv', EPIC_CSV);
  assert.strictEqual(r.status, 303);
  const draftUrl = r.headers.location;
  assert.match(draftUrl, /^\/studio\/epic\/drafts\/\d+$/);
  r = await req('GET', draftUrl, { cookie: owner.cookie });
  assert.strictEqual(r.status, 200);
  assert.match(r.body, /Moth Quest/); assert.match(r.body, /Other Game/);
  assert.match(r.body, /2026-11-03 to 2026-11-05/);
  assert.match(r.body, /\$40\.00/);                                     // net total
  assert.match(r.body, /Import 3 row\(s\)/);
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM store_sales WHERE store = 'epic'").get().n, 0, 'nothing saved by the preview');
  // Without a date column the page explains what's missing and keeps the column pickers
  r = await req('GET', draftUrl + '?col_date=&col_net=6', { cookie: owner.cookie });
  assert.match(r.body, /couldn&#39;t find the date column/);
  assert.match(r.body, /name="col_date"/);
  r = await post(owner, draftUrl + '/confirm', { col_date: '0', col_product: '1', col_productId: '2', col_country: '3', col_units: '4', col_gross: '5', col_net: '6' });
  assert.match(msg(r), /ok=Imported 3 Epic row\(s\), 2026-11-03 to 2026-11-05/);
  assert.strictEqual(db.prepare("SELECT SUM(net4) AS n FROM store_sales WHERE studio_id = ? AND store = 'epic'").get(S).n, 400000);
  const home = await req('GET', '/studio/', { cookie: owner.cookie });
  assert.match(home.body, /epic-nov\.csv/);
  assert.match((await req('GET', '/studio/history', { cookie: owner.cookie })).body, /Epic Games Store report imported/);
  r = await req('GET', draftUrl, { cookie: owner.cookie });
  assert.match(msg(r), /upload has expired/, 'a confirmed draft is gone');
});

test('the game page shows an Epic column; product choices limit a game to its products', async () => {
  let r = await req('GET', G, { cookie: owner.cookie });
  assert.match(r.body, /<th>Epic<\/th>/);
  assert.strictEqual(monthRow('2026-11').epicCents, 2000);            // $40 x (1 - 0%) x 0.5
  assert.match(r.body, /name="epic_product" value="offMQ"/);
  r = await post(owner, G + '/products', { epic_sent: '1', epic_product: 'offMQ', epic_cut_pct: '0' });
  assert.match(msg(r), /ok=Stores saved/);
  assert.deepStrictEqual(stores.gameProducts(db, game()).epic, ['offMQ']);
  assert.strictEqual(monthRow('2026-11').epicCents, 1600);            // only Moth Quest: $32 x 0.5
  r = await post(owner, G + '/products', { epic_sent: '1', epic_product: 'not-ours' });
  assert.strictEqual(stores.gameProducts(db, game()).epic, null, 'unknown products are ignored; none ticked = all');
  assert.strictEqual(monthRow('2026-11').epicCents, 2000);
});

test('amounts in a currency other than USD or the studio\'s are left out, with a notice', async () => {
  const ins = db.prepare("INSERT INTO store_sales (studio_id, store, date, product_id, product_name, currency, gross4, net4) VALUES (?, 'itch', ?, '11', 'Moth Quest', ?, ?, ?)");
  ins.run(S, today, 'GBP', 120000, 120000);
  ins.run(S, today, 'EUR', 100000, 100000);                            // the studio's own currency (€): counted as it is
  const r = await req('GET', G, { cookie: owner.cookie });
  assert.match(r.body, /Left out of the revenue: itch\.io GBP 12\.00/);
  assert.strictEqual(monthRow(thisMonth).itchCents, 2000 + 800);       // €10 less the 20% cut
  assert.deepStrictEqual(revenue.storeSkipped(db, game()), [{ store: 'itch', currency: 'GBP', net4: 120000 }]);
});

test('a generic import that looks like the same store warns about counting twice', async () => {
  const csv = Buffer.from('date,amount\n' + today + ',5\n');
  const id = imports.createDraft(db, game(), 'itch.io', 'itch-by-hand.csv', csv);
  imports.confirm(db, game(), imports.getDraft(db, game(), id), imports.options(imports.parse(csv.toString()), { date_col: 0, amount_col: 1 }));
  const r = await req('GET', G, { cookie: owner.cookie });
  assert.match(r.body, /Counted twice\?/);
  assert.match(r.body, /itch\.io sales from Dioba and also an imported report from "itch\.io"/);
  assert.deepStrictEqual(revenue.storeOverlap(db, game()).map((o) => o.store), ['itch']);
});

test('a viewer can\'t connect, sync, disconnect or import', async () => {
  const keyBefore = db.prepare('SELECT key_enc FROM store_keys WHERE studio_id = ?').get(S).key_enc;
  const salesBefore = db.prepare('SELECT COUNT(*) AS n FROM store_sales WHERE studio_id = ?').get(S).n;
  for (const [p, f] of [['/studio/itch/key', { key: GOOD }], ['/studio/itch/sync', {}], ['/studio/itch/disconnect', { delete_data: '1' }],
    [G + '/products', { itch_sent: '1', itch_cut_pct: '50' }], ['/studio/epic/imports/1/delete', {}]]) {
    const r = await post(viewer, p, f);
    assert.match(msg(r), /only its editors and owner can change things/, p);
  }
  const r = await upload('/studio/epic/upload', viewer, 'v.csv', EPIC_CSV);
  assert.match(msg(r), /only its editors and owner can change things/);
  assert.strictEqual(db.prepare('SELECT key_enc FROM store_keys WHERE studio_id = ?').get(S).key_enc, keyBefore);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM store_sales WHERE studio_id = ?').get(S).n, salesBefore);
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM store_drafts WHERE studio_id = ?").get(S).n, 0);
  assert.strictEqual(games.get(db, S, game().id).itch_cut_pct, 20);
});

test('another studio\'s Epic drafts and imports are refused by number', async () => {
  const X = studios.addStudio(db, 'Other Studio', 'x@other.example');
  const xDraft = epic.createDraft(db, X, 'x.csv', Buffer.from(EPIC_CSV));
  const xImport = epic.confirm(db, X, epic.createDraft(db, X, 'x2.csv', Buffer.from(EPIC_CSV)), null, 'x@other.example').id;
  let r = await req('GET', '/studio/epic/drafts/' + xDraft, { cookie: owner.cookie });
  assert.match(msg(r), /upload has expired/);
  r = await post(owner, '/studio/epic/drafts/' + xDraft + '/confirm');
  assert.match(msg(r), /upload has expired/);
  r = await post(owner, '/studio/epic/imports/' + xImport + '/delete');
  assert.match(msg(r), /err=That import isn't in your studio/);
  assert.ok(epic.getDraft(db, X, xDraft));
  assert.strictEqual(epic.listImports(db, X).length, 1);
});

test('deleting an Epic import removes its sales', async () => {
  const imp = epic.listImports(db, S)[0];
  const r = await post(owner, '/studio/epic/imports/' + imp.id + '/delete');
  assert.match(msg(r), /ok=Deleted the Epic import epic-nov\.csv/);
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM store_sales WHERE studio_id = ? AND store = 'epic'").get(S).n, 0);
  assert.match((await req('GET', '/studio/history', { cookie: owner.cookie })).body, /Epic Games Store import deleted/);
});

test('disconnecting itch.io keeps its sales unless asked; deleting them clears the snapshots too', async () => {
  let r = await post(owner, '/studio/itch/disconnect');
  assert.match(msg(r), /ok=itch\.io is disconnected\. The itch\.io sales Dioba saved are kept/);
  assert.strictEqual(stores.keyInfo(db, S, 'itch'), null);
  assert.ok(stores.hasData(db, S, 'itch'));
  let home = await req('GET', '/studio/', { cookie: owner.cookie });
  assert.match(home.body, /Connect itch\.io/);
  assert.match(home.body, /Delete the saved itch\.io sales/);
  r = await post(owner, '/studio/itch/sync');
  assert.match(msg(r), /err=Connect itch\.io first/);
  // Connect again, then disconnect and delete everything
  r = await post(owner, '/studio/itch/key', { key: GOOD });
  assert.match(msg(r), /ok=itch\.io is connected/);
  await until(() => { const k = stores.keyInfo(db, S, 'itch'); return k && k.last_ok_at && !k.running_since; }, 'the sync');
  r = await post(owner, '/studio/itch/disconnect', { delete_data: '1' });
  assert.match(msg(r), /ok=itch\.io is disconnected\. The itch\.io sales Dioba saved are deleted/);
  assert.ok(!stores.hasData(db, S, 'itch'));
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM itch_snapshots WHERE studio_id = ?').get(S).n, 0);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM game_products WHERE studio_id = ? AND store = ?').get(S, 'itch').n, 0);
  home = await req('GET', G, { cookie: owner.cookie });
  assert.ok(!/<th>itch\.io<\/th>/.test(home.body), 'the itch.io column goes with the data');
  const hist = await req('GET', '/studio/history', { cookie: owner.cookie });
  assert.match(hist.body, /itch\.io disconnected/);
  assert.ok(!hist.body.includes(GOOD));
});

test('the demo can\'t connect itch.io but can import an Epic report', async () => {
  const D = demo.create(db);
  const d = await login(D);
  const home = await req('GET', '/studio/', { cookie: d.cookie });
  assert.ok(!/action="\/studio\/itch\/key"/.test(home.body), 'no itch.io key form in the demo');
  const calls = itchState.calls.length;
  for (const p of ['/studio/itch/key', '/studio/itch/sync', '/studio/itch/disconnect']) {
    const r = await post(d, p, { key: GOOD });
    assert.match(msg(r), /err=The demo can't connect to itch\.io/, p);
  }
  assert.strictEqual(itchState.calls.length, calls, 'itch.io was never asked');
  assert.strictEqual(stores.keyInfo(db, D, 'itch'), null);
  let r = await upload('/studio/epic/upload', d, 'demo-epic.csv', EPIC_CSV);
  assert.match(r.headers.location, /^\/studio\/epic\/drafts\/\d+$/);
  r = await post(d, r.headers.location + '/confirm');
  assert.match(msg(r), /ok=Imported 3 Epic row\(s\)/);
});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  let failed = 0;
  for (const [n, fn] of tests) {
    try { await fn(); console.log('ok   ' + n); } catch (e) { failed++; console.log('FAIL ' + n + '\n     ' + (e.stack || e).toString().split('\n').slice(0, 4).join('\n     ')); }
  }
  server.close(); db.close();
  console.log('app stores web tests: ' + (tests.length - failed) + ' of ' + tests.length + ' passed');
  process.exit(failed ? 1 : 0);
})();
