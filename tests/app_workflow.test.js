// Tests for the team-to-statements workflow: several people in one save, empty months, half-sent months, and
// corrected statements that were already marked paid. Run: node tests/app_workflow.test.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { open } = require('../app/lib/db');
const studios = require('../app/lib/studios');
const team = require('../app/lib/team');
const payouts = require('../app/lib/payouts');
const pages = require('../app/lib/pages-payouts');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-workflow-'));
const db = open(path.join(tmp, 'w.db'));
const sid = studios.addStudio(db, 'Moth Games', 'lead@moth.example');
const game = () => db.prepare('SELECT * FROM games WHERE studio_id = ?').get(sid);
for (const [m, c] of [['2026-08', 300000], ['2026-09', 0], ['2026-10', 500000]]) db.prepare('INSERT INTO revenue_months (game_id, studio_id, month, override_cents) VALUES (?, ?, ?, ?)').run(game().id, sid, m, c);
const studio = { name: 'Moth Games', email: 'lead@moth.example', role: 'owner' };
const send = (month, sent = []) => payouts.sendMonth(db, Buffer.alloc(32, 1), game(), month, { baseUrl: 'http://x', studio, send: async (m) => sent.push(m.to) });

test('several new people in one save; a row without a name stops the whole save', () => {
  const f = { 'name.new': 'Ana', 'email.new': 'ana@moth.example', 'share_pct.new': '10', 'name.new3': 'Ben', 'share_pct.new3': '5', 'email.new3': 'ben@moth.example' };
  assert.throws(() => team.planAll(db, game(), Object.assign({}, f, { 'share_pct.new2': '7' })), /Give each new person a name/);
  assert.strictEqual(team.list(db, game().id).length, 0);
  const lines = team.applyAll(db, game(), team.planAll(db, game(), f));
  assert.deepStrictEqual(lines.map((l) => l[0]), ['Person added: Ana', 'Person added: Ben']);
  assert.deepStrictEqual(team.list(db, game().id).map((m) => m.name), ['Ana', 'Ben']);
});

test('a month with no revenue has nothing to send: no empty statements, "Nothing to pay" on the overview', async () => {
  const v = payouts.monthView(db, game(), '2026-09');
  assert.ok(v.people.every((p) => !p.due));
  const sent = [];
  const out = await send('2026-09', sent);
  assert.deepStrictEqual(sent, []);
  assert.strictEqual(out.sent.length, 0);
  const o = pages.payoutsPage({ studio, csrf: 'x', calc: payouts.calc(db, game()), sent: payouts.sentFor(db, game()), games: [game()] });
  assert.match(o, /Sep 2026<\/a>(?:(?!<\/tr>)[\s\S])*Nothing to pay/);
  assert.match(o, /2 months have statements to check and send; the newest is Oct 2026/);
});

test('a half-sent month says how many are still to send', async () => {
  db.prepare("UPDATE team_members SET email = '' WHERE name = 'Ben'").run();
  await send('2026-08');
  const o = pages.payoutsPage({ studio, csrf: 'x', calc: payouts.calc(db, game()), sent: payouts.sentFor(db, game()), games: [game()] });
  assert.match(o, /1 sent, 1 to send/);
});

test('correcting a statement that was marked paid clears the paid mark and says so before sending', async () => {
  const ana = team.list(db, game().id).find((m) => m.name === 'Ana');
  payouts.markPaid(db, game(), ana.id, '2026-08', { paid_at: '2026-09-05', method: 'Bank transfer' });
  team.update(db, ana, { name: 'Ana', email: 'ana@moth.example', share_pct: '12' });
  const v = payouts.monthView(db, game(), '2026-08');
  const h = pages.monthPage({ studio, csrf: 'x', view: v, today: '2026-12-05', games: [game()] });
  assert.match(h, /corrected, was €300\.00, which you marked paid: after sending, mark the new amount paid/);
  await send('2026-08');
  const row = db.prepare("SELECT total_cents, paid_at, paid_method FROM statements WHERE member_id = ? AND month = '2026-08'").get(ana.id);
  assert.deepStrictEqual({ ...row }, { total_cents: 36000, paid_at: null, paid_method: null });
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + String(e.stack || e).split('\n').slice(0, 3).join('\n     ')); }
  }
  db.close();
  console.log('workflow tests: ' + (tests.length - failed) + ' of ' + tests.length + ' passed');
  process.exit(failed ? 1 : 0);
})();
