// Tests for games, CSV imports, the change history and upgrading older databases. Run: node tests/app_games.test.js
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
const imports = require('../app/lib/imports');
const { createApp } = require('../app/server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-games-'));
secretLib.createSecretFile(path.join(tmp, 'secret.key'));
const secret = secretLib.loadSecret(path.join(tmp, 'secret.key'));

const tests = [];
const test = (n, fn) => tests.push([n, fn]);

/* ---------- Upgrading a database made by the previous release ---------- */

test('a database from the previous release moves into a first game, once', () => {
  const file = path.join(tmp, 'old.db');
  const old = new DatabaseSync(file);
  old.exec(`
    CREATE TABLE studios (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL);
    CREATE TABLE studio_settings (studio_id INTEGER PRIMARY KEY REFERENCES studios(id) ON DELETE CASCADE, currency TEXT NOT NULL DEFAULT '€',
      steam_cut_pct REAL NOT NULL DEFAULT 30, usd_rate REAL NOT NULL DEFAULT 1, start_month TEXT NOT NULL DEFAULT '', apps TEXT NOT NULL DEFAULT '',
      advance_cents INTEGER NOT NULL DEFAULT 0, recoup_flat INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE revenue_months (studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE, month TEXT NOT NULL, steam_cut_pct REAL, usd_rate REAL,
      other_cents INTEGER NOT NULL DEFAULT 0, override_cents INTEGER, PRIMARY KEY (studio_id, month));
    CREATE TABLE team_members (id INTEGER PRIMARY KEY, studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '', share_pct REAL NOT NULL DEFAULT 0, starts TEXT NOT NULL DEFAULT 'first', cap_cents INTEGER, flat_cents INTEGER,
      flat_when TEXT NOT NULL DEFAULT 'once', link_hash TEXT UNIQUE, link_enc TEXT, created_at TEXT NOT NULL);
    CREATE INDEX team_by_studio ON team_members (studio_id);
    CREATE TABLE statements (member_id INTEGER NOT NULL REFERENCES team_members(id) ON DELETE CASCADE, studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
      month TEXT NOT NULL, total_cents INTEGER NOT NULL, detail TEXT NOT NULL, sent_at TEXT NOT NULL, sent_to TEXT NOT NULL, paid_at TEXT, paid_method TEXT, PRIMARY KEY (member_id, month));
    INSERT INTO studios VALUES (1, 'Old Studio', 'old@example.com', '2026-12-01T00:00:00Z'), (2, 'Empty Studio', 'empty@example.com', '2026-12-01T00:00:00Z');
    INSERT INTO studio_settings (studio_id, currency, steam_cut_pct, usd_rate, start_month, apps, advance_cents, recoup_flat) VALUES (1, '$', 25, 0.95, '2026-03', '480', 500000, 1);
    INSERT INTO revenue_months VALUES (1, '2026-07', NULL, NULL, 1500, 420000);
    INSERT INTO team_members (id, studio_id, name, share_pct, created_at) VALUES (7, 1, 'Ana', 10, '2026-12-01T00:00:00Z');
    INSERT INTO statements VALUES (7, 1, '2026-07', 42000, '{}', '2026-12-01T00:00:00Z', 'ana@example.com', NULL, NULL);
  `);
  old.close();
  let db = open(file);
  const g = db.prepare('SELECT * FROM games WHERE studio_id = 1').all();
  assert.strictEqual(g.length, 1);
  assert.deepStrictEqual([g[0].name, g[0].apps, g[0].steam_cut_pct, g[0].usd_rate, g[0].start_month, g[0].advance_cents, g[0].recoup_flat], ['My game', '480', 25, 0.95, '2026-03', 500000, 1]);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM games WHERE studio_id = 2').get().n, 1);
  assert.deepStrictEqual({ ...db.prepare('SELECT game_id, month, other_cents, override_cents FROM revenue_months').get() }, { game_id: g[0].id, month: '2026-07', other_cents: 1500, override_cents: 420000 });
  assert.strictEqual(db.prepare('SELECT game_id FROM team_members WHERE id = 7').get().game_id, g[0].id);
  assert.strictEqual(db.prepare('SELECT total_cents FROM statements WHERE member_id = 7').get().total_cents, 42000);
  db.close();
  db = open(file);                                    // opening again changes nothing
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM games').get().n, 2);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM revenue_months').get().n, 1);
  db.close();
});

/* ---------- Reading store reports ---------- */

test('amounts in any common format', () => {
  const cases = [['1,234.56', 1234.56], ['1.234,56', 1234.56], ['1234,5', 1234.5], ['1,234', 1234], ['$12.50', 12.5], ['€ 7,00', 7], ['(3.20)', -3.2],
    ['-4', -4], ['4-', -4], ['USD 1 000.25', 1000.25], ['', null], ['n/a', null], ['12.345.678', 12345678], ["1'234.50", 1234.5]];
  for (const [s, want] of cases) assert.strictEqual(imports.amountOf(s), want, s);
});

test('typed numbers: a European rate stays a rate, and 1.250 in money is a thousand and some', () => {
  const { num } = require('../app/lib/revenue');
  const rates = [['1,085', 1.085], ['0,925', 0.925], ['1.085', 1.085], ['12,5', 12.5], ['30', 30], ['', null]];
  for (const [s, want] of rates) assert.strictEqual(num(s), want, 'rate ' + s);
  const money = [['1.250', 1250], ['1,250', 1250], ['1.250,50', 1250.5], ['1,250.50', 1250.5], ['1 250,50', 1250.5], ['12,50', 12.5], ['0,925', 0.925],
    ['1.250.000', 1250000], ['€12.50', 12.5], ['-3,5', -3.5]];
  for (const [s, want] of money) assert.strictEqual(num(s, { money: true }), want, 'money ' + s);
  for (const bad of ['1.2.3', 'abc', '12,34,5']) assert.throws(() => num(bad, { money: true }), /not a valid number/, bad);
});

test('dates in any common format, to a month', () => {
  const cases = [['2026-08-31', 'auto', '2026-08'], ['2026/8/1', 'auto', '2026-08'], ['2026-08-31T23:59:00Z', 'auto', '2026-08'], ['31/08/2026', 'auto', '2026-08'],
    ['08/31/2026', 'auto', '2026-08'], ['05/09/2026', 'dmy', '2026-09'], ['05/09/2026', 'mdy', '2026-05'], ['31.08.26', 'auto', '2026-08'],
    ['Aug 2026', 'auto', '2026-08'], ['August 31, 2026', 'auto', '2026-08'], ['31 Aug 2026', 'auto', '2026-08'], ['2026-13-01', 'auto', null], ['total', 'auto', null]];
  for (const [s, fmt, want] of cases) assert.strictEqual(imports.monthOf(s, fmt), want, s + ' ' + fmt);
  assert.strictEqual(imports.detectFormat(['01/02/2026', '15/02/2026']), 'dmy');
  assert.strictEqual(imports.detectFormat(['01/02/2026', '02/15/2026']), 'mdy');
});

test('CSV files: title lines, quotes, semicolons, UTF-16, and a good column guess', () => {
  const steamish = 'Sales report for Moth Games\nGenerated 2026-09-02\n\nDate,Product,"Units Sold","Net Sales (USD)"\n2026-08-01,"Space Game, Deluxe",3,"1,050.00"\n2026-08-02,Space Game,1,350.00\n2026-09-01,Space Game,2,700.00\nTotal,,6,"2,100.00"\n';
  const p = imports.parse(steamish);
  assert.deepStrictEqual(p.header, ['Date', 'Product', 'Units Sold', 'Net Sales (USD)']);
  assert.strictEqual(p.rows[0][1], 'Space Game, Deluxe');
  const g = imports.guess(p);
  assert.strictEqual(g.date_col, 0); assert.strictEqual(g.amount_col, 3);
  const t = imports.totals(p, imports.options(p, Object.assign({}, g, { rate: '0.9', cut: '0' })));
  assert.deepStrictEqual(t.months.map((m) => [m.month, m.cents]), [['2026-08', 126000], ['2026-09', 63000]]);
  assert.strictEqual(t.skipped, 1);                    // the Total line
  const euro = 'Datum;Spiel;Betrag\n31.08.2026;A;10,50\n01.09.2026;A;1.000,25\n';
  const pe = imports.parse(euro);
  const te = imports.totals(pe, imports.options(pe, imports.guess(pe)));
  assert.deepStrictEqual(te.months.map((m) => [m.month, m.cents]), [['2026-08', 1050], ['2026-09', 100025]]);
  const utf16 = Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from('Date\tAmount\n2026-08-01\t5.00\n', 'utf16le')]);
  assert.deepStrictEqual(imports.parse(imports.decode(utf16)).header, ['Date', 'Amount']);
  assert.throws(() => imports.parse('just one column\nno separators'), /doesn't look like a CSV/);
});

/* ---------- The web app with two games ---------- */

const db = open(path.join(tmp, 'games.db'));
const studioId = studios.addStudio(db, 'Moth Games', 'lead@moth.example');
const otherId = studios.addStudio(db, 'Other Studio', 'boss@other.example');
const ins = db.prepare('INSERT INTO sales (studio_id, date, line_item_type, appid, packageid, country, platform, currency, net_units, gross_usd4, returns_usd4, tax_usd4, net_usd4) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
ins.run(studioId, '2026-08-03', 'Package', '480', '1', 'DE', 'Windows', 'EUR', 10, 10000000, 0, 0, 10000000);   // $1,000 for app 480
ins.run(studioId, '2026-08-04', 'Package', '999', '2', 'DE', 'Windows', 'EUR', 10, 20000000, 0, 0, 20000000);   // $2,000 for app 999
const mails = [];
const app = createApp({ db, secret, config: { baseUrl: 'http://localhost' }, mail: async (m) => { mails.push(m); }, log: { error: () => {} } });
const server = http.createServer(app);
let base, me, them, gameA, gameB;

function req(method, p, { form, cookie, body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body || (form ? new URLSearchParams(form).toString() : null);
    const h = Object.assign({}, form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}, data ? { 'Content-Length': Buffer.byteLength(data) } : {}, cookie ? { Cookie: cookie } : {}, headers);
    const r = http.request(base + p, { method, headers: h }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
function upload(p, who, fields, fileName, content) {
  const boundary = '----dioba' + Date.now();
  const parts = Object.entries(Object.assign({ csrf: who.csrf }, fields)).map(([k, v]) => '--' + boundary + '\r\nContent-Disposition: form-data; name="' + k + '"\r\n\r\n' + v + '\r\n').join('');
  const body = Buffer.concat([Buffer.from(parts + '--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="' + fileName + '"\r\nContent-Type: text/csv\r\n\r\n'),
    Buffer.isBuffer(content) ? content : Buffer.from(content), Buffer.from('\r\n--' + boundary + '--\r\n')]);
  return req('POST', p, { cookie: who.cookie, body, headers: { 'Content-Type': 'multipart/form-data; boundary=' + boundary } });
}
function login(id) {
  const st = db.prepare('SELECT email FROM studios WHERE id = ?').get(id);
  const s = auth.consumeLogin(db, auth.requestLogin(db, st.email).token);
  return { cookie: 'dioba_session=' + s.cookie, csrf: db.prepare('SELECT csrf FROM sessions WHERE studio_id = ? ORDER BY created_at DESC').get(id).csrf };
}
const msg = (r) => decodeURIComponent(String(r.headers.location || '')).replace(/\+/g, ' ');
const G = (g, rest = '') => '/studio/games/' + g + rest;

test('a studio adds a second game; each game counts only its own Steam apps', async () => {
  me = login(studioId); them = login(otherId);
  gameA = db.prepare('SELECT id FROM games WHERE studio_id = ?').get(studioId).id;
  let r = await req('POST', '/studio/games/add', { cookie: me.cookie, form: { csrf: me.csrf, name: 'Second <Game>' } });
  gameB = Number(r.headers.location.match(/games\/(\d+)/)[1]);
  const home = await req('GET', '/studio/', { cookie: me.cookie });
  assert.match(home.body, /Second &lt;Game&gt;/);
  assert.match(home.body, /set this game's app IDs/);
  await req('POST', G(gameA, '/settings'), { cookie: me.cookie, form: { csrf: me.csrf, steam_cut_pct: '30', usd_rate: '1', apps: '480' } });
  await req('POST', G(gameB, '/settings'), { cookie: me.cookie, form: { csrf: me.csrf, steam_cut_pct: '30', usd_rate: '1', apps: '999' } });
  const a = await req('GET', G(gameA), { cookie: me.cookie });
  const b = await req('GET', G(gameB), { cookie: me.cookie });
  assert.match(a.body, /€700\.00/); assert.ok(!a.body.includes('€1,400.00'));     // $1,000 less 30%
  assert.match(b.body, /€1,400\.00/); assert.ok(!b.body.includes('€700.00'));     // $2,000 less 30%
});

test('each game has its own team; a person can\'t be changed through another game', async () => {
  await req('POST', G(gameA, '/team/add'), { cookie: me.cookie, form: { csrf: me.csrf, name: 'Ana', email: 'ana@example.com', share_pct: '10' } });
  await req('POST', G(gameB, '/team/add'), { cookie: me.cookie, form: { csrf: me.csrf, name: 'Bo', email: 'bo@example.com', share_pct: '50' } });
  const ana = db.prepare("SELECT id FROM team_members WHERE name = 'Ana'").get().id;
  let r = await req('POST', G(gameB, '/team/' + ana), { cookie: me.cookie, form: { csrf: me.csrf, name: 'Moved', share_pct: '90' } });
  assert.match(msg(r), /isn't on this game's team/);
  const pa = await req('GET', G(gameA, '/payouts'), { cookie: me.cookie });
  assert.match(pa.body, /Ana/); assert.ok(!pa.body.includes('>Bo<'));
  assert.match(pa.body, /€70\.00/);                                                // 10% of €700
  r = await req('POST', G(gameB, '/payouts/2026-08/send'), { cookie: me.cookie, form: { csrf: me.csrf, confirm: '1' } });
  assert.strictEqual(mails.length, 1);
  assert.match(mails[0].subject, /your statement for Second <Game>, August 2026/);
  assert.match(mails[0].text, /€700\.00/);                                         // 50% of €1,400
  r = await req('GET', G(gameA), { cookie: them.cookie });
  assert.strictEqual(r.status, 404);
  r = await req('POST', G(gameA, '/settings'), { cookie: them.cookie, form: { csrf: them.csrf, apps: '1' } });
  assert.match(msg(r), /isn't in your studio/);
});

test('a CSV report is uploaded, checked month by month, then imported into one game', async () => {
  const csv = 'itch.io payouts\nDate,Item,Amount,Currency\n2026-08-10,Second Game,"12.00",USD\n2026-08-20,Second Game,8.00,USD\n2026-09-05,Other Item,99.00,USD\n2026-09-06,Second Game,10.00,USD\n';
  let r = await upload(G(gameB, '/import'), me, { store: 'itch.io' }, 'payouts.csv', csv);
  assert.strictEqual(r.status, 303);
  const draftUrl = r.headers.location;
  assert.match(draftUrl, new RegExp('^' + G(gameB, '/import/') + '\\d+$'));
  let page = await req('GET', draftUrl, { cookie: me.cookie });
  assert.match(page.body, /Import itch\.io sales/);
  assert.match(page.body, /<option value="2" selected>Amount<\/option>/);
  assert.strictEqual((await req('GET', draftUrl.replace(G(gameB), G(gameA)), { cookie: me.cookie })).status, 303);   // drafts belong to their game
  const choice = { csrf: me.csrf, date_col: '0', date_format: 'auto', amount_col: '2', filter_col: '1', filter_value: 'second game', currency_note: 'USD', rate: '0.5', cut: '10' };
  page = await req('POST', draftUrl + '/preview', { cookie: me.cookie, form: choice });
  assert.match(page.body, /3 row\(s\) used, 1 skipped/);
  assert.match(page.body, /€9\.00/);                    // August: (12 + 8) x 0.5 less 10%
  assert.match(page.body, /€4\.50/);                    // September: 10 x 0.5 less 10%
  r = await req('POST', draftUrl + '/confirm', { cookie: me.cookie, form: choice });
  assert.match(msg(r), /Imported 2 month\(s\) from itch\.io/);
  const b = await req('GET', G(gameB), { cookie: me.cookie });
  assert.match(b.body, /Imported reports/); assert.match(b.body, /payouts\.csv/);
  assert.match(b.body, /€1,409\.00/);                  // August: Steam €1,400 + import €9
  assert.match(b.body, /Sep 2026/);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM import_drafts').get().n, 0);   // the file itself is gone
  const a = await req('GET', G(gameA), { cookie: me.cookie });
  assert.ok(!a.body.includes('payouts.csv'));
  // the same report again: the preview warns that those months would count twice
  r = await upload(G(gameB, '/import'), me, { store: 'ITCH.IO' }, 'again.csv', csv);
  page = await req('POST', r.headers.location + '/preview', { cookie: me.cookie, form: choice });
  assert.match(page.body, /already has imports from ITCH\.IO for Aug 2026, Sep 2026/);
  // and it's removed again
  const imp = db.prepare('SELECT id FROM imports WHERE game_id = ?').get(gameB).id;
  r = await req('POST', G(gameB, '/imports/' + imp + '/delete'), { cookie: me.cookie, form: { csrf: me.csrf } });
  assert.match(msg(r), /Removed the itch\.io import/);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM import_months').get().n, 0);
});

test('uploads: the CSRF token is checked, and wrong or too large files are refused', async () => {
  let r = await upload(G(gameB, '/import'), { cookie: me.cookie, csrf: 'wrong' }, { store: 'x' }, 'a.csv', 'Date,Amount\n2026-08-01,1\n');
  assert.strictEqual(r.status, 403);
  r = await upload(G(gameB, '/import'), me, { store: 'x' }, 'a.txt', 'hello world');
  assert.match(msg(r), /doesn't look like a CSV/);
  r = await upload(G(gameB, '/import'), me, { store: 'x' }, 'big.csv', Buffer.alloc(imports.MAX_FILE + 100000, 'a'));
  assert.strictEqual(r.status, 413);
});

test('the history records who changed what, per game, and only for that studio', async () => {
  const anaRow = db.prepare("SELECT id FROM team_members WHERE name = 'Ana'").get();
  await req('POST', G(gameA, '/team/' + anaRow.id), { cookie: me.cookie, form: { csrf: me.csrf, name: 'Ana', email: 'ana@example.com', share_pct: '12' } });
  await req('POST', G(gameA, '/revenue/2026-08'), { cookie: me.cookie, form: { csrf: me.csrf, override: '650' } });
  const h = await req('GET', G(gameA, '/history'), { cookie: me.cookie });
  assert.match(h.body, /Person changed: Ana/); assert.match(h.body, /share % 10 → 12/);
  assert.match(h.body, /Revenue for August 2026 changed/); assert.match(h.body, /actually received default → 650\.00/);
  assert.match(h.body, /lead@moth\.example/);
  assert.ok(!h.body.includes('Person added: Bo'));    // game B's entries stay on game B
  const all = await req('GET', '/studio/history', { cookie: me.cookie });
  assert.match(all.body, /Person added: Bo/); assert.match(all.body, /Sales report imported/); assert.match(all.body, /Statements sent for August 2026/);
  assert.match(all.body, /Second &lt;Game&gt;/);
  const other = await req('GET', '/studio/history', { cookie: them.cookie });
  assert.ok(!other.body.includes('Ana')); assert.match(other.body, /Nothing yet/);
});

test('a game is deleted only by typing its name, and the last game can\'t be deleted', async () => {
  let r = await req('POST', G(gameB, '/delete'), { cookie: me.cookie, form: { csrf: me.csrf, confirm: 'wrong' } });
  assert.match(msg(r), /Type the game's name/);
  r = await req('POST', G(gameB, '/delete'), { cookie: me.cookie, form: { csrf: me.csrf, confirm: 'Second <Game>' } });
  assert.match(msg(r), /Deleted Second <Game>/);
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM team_members WHERE name = 'Bo'").get().n, 0);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM sales WHERE studio_id = ?').get(studioId).n, 2);   // Steam sales stay
  r = await req('POST', G(gameA, '/delete'), { cookie: me.cookie, form: { csrf: me.csrf, confirm: 'My game' } });
  assert.match(msg(r), /needs at least one game/);
  const h = await req('GET', '/studio/history', { cookie: me.cookie });
  assert.match(h.body, /Game deleted/);
});

test('a studio without Steam adds months by hand, sees no Steam columns, and the checklist ticks off', async () => {
  const otherGame = db.prepare('SELECT id FROM games WHERE studio_id = ?').get(otherId).id;
  let home = await req('GET', '/studio/', { cookie: them.cookie });
  assert.match(home.body, /Getting started/);
  assert.ok(!/class="done"/.test(home.body));
  let page = await req('GET', G(otherGame), { cookie: them.cookie });
  assert.match(page.body, /Add a month by hand/);
  assert.ok(!page.body.includes('Steam net (USD)'));
  let r = await req('POST', G(otherGame, '/revenue/add'), { cookie: them.cookie, form: { csrf: them.csrf, month: '2026-07', amount: '1.250,50' } });
  assert.match(msg(r), /Added July 2026/);
  r = await req('POST', G(otherGame, '/revenue/add'), { cookie: them.cookie, form: { csrf: them.csrf, month: '2099-01', amount: '5' } });
  assert.match(msg(r), /hasn't happened yet/);
  r = await req('POST', G(otherGame, '/revenue/add'), { cookie: them.cookie, form: { csrf: them.csrf, month: '2026-08', amount: '' } });
  assert.match(msg(r), /Type the amount/);
  r = await req('POST', G(otherGame, '/revenue/add'), { cookie: me.cookie, form: { csrf: me.csrf, month: '2026-07', amount: '1' } });   // not their game
  assert.match(msg(r), /isn't in your studio/);
  page = await req('GET', G(otherGame), { cookie: them.cookie });
  assert.match(page.body, /€1,250\.50/);
  const h = await req('GET', G(otherGame, '/history'), { cookie: them.cookie });
  assert.match(h.body, /Revenue for July 2026 typed in/);
  await req('POST', G(otherGame, '/team/add'), { cookie: them.cookie, form: { csrf: them.csrf, name: 'Cy', share_pct: '20' } });
  home = await req('GET', '/studio/', { cookie: them.cookie });
  assert.strictEqual((home.body.match(/class="done"/g) || []).length, 2);    // revenue and team done; sending is next
});

test('emails: branded HTML with a plain-text version, and nothing typed is trusted', () => {
  const emails = require('../app/lib/emails');
  const l = emails.login({ email: 'a@example.com', link: 'https://dioba.app/studio/auth?token=T0K' });
  assert.strictEqual(l.subject, 'Your Dioba login link');
  assert.match(l.text, /https:\/\/dioba\.app\/studio\/auth\?token=T0K/);
  assert.match(l.html, /href="https:\/\/dioba\.app\/studio\/auth\?token=T0K"/);
  assert.match(l.html, /email-logo\.png/); assert.ok(!/\.svg/.test(l.html));
  const s = emails.statement({ studio: { name: 'Evil <script>', email: 'x@example.com' }, member: { name: '<img src=x>' }, game: 'G&G', month: '2026-08',
    s: { currency: '€', total: 12345, revenue: 100000, recouped: 0, share: 12345, sharePct: 12.5, starts: 'first', base: 100000, flat: 0, paidSoFar: 12345, cap: null }, link: 'https://dioba.app/studio/s/abc', changed: true });
  assert.ok(!s.html.includes('<script>') && !s.html.includes('<img src=x>'));
  assert.match(s.html, /Evil &lt;script&gt;/); assert.match(s.html, /G&amp;G/);
  assert.match(s.html, /€123\.45/); assert.match(s.text, /€123\.45/);
  assert.match(s.text, /replaces the statement sent earlier/);
  assert.match(s.text, /Your share: 12\.5% of all revenue received: €123\.45/);
});

server.listen(0, '127.0.0.1', async () => {
  base = 'http://127.0.0.1:' + server.address().port;
  let passed = 0;
  for (const [n, fn] of tests) {
    try { await fn(); passed++; } catch (e) { console.error('FAIL: ' + n + '\n', e); process.exitCode = 1; }
  }
  console.log('app games tests: ' + passed + ' of ' + tests.length + ' passed');
  server.close(); db.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* Windows file locks */ }
});
