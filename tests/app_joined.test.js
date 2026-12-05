// Tests for people who join a game later: the engine, the Team form, payouts and statements. Run: node tests/app_joined.test.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Engine = require('../calculator/engine');
const { open } = require('../app/lib/db');
const studios = require('../app/lib/studios');
const team = require('../app/lib/team');
const payouts = require('../app/lib/payouts');
const pages = require('../app/lib/pages-payouts');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('engine: before the month they join a person gets nothing; recoupment is unaffected', () => {
  const base = { advance: 1000, revenue: [1000, 2000, 3000], team: [{ name: 'Ana', share: 0.1, starts: 'first' }, { name: 'Ben', share: 0.1, starts: 'after', flat: 50, flatWhen: 'monthly' }] };
  const late = Engine.compute(Object.assign({}, base, { team: [base.team[0], Object.assign({}, base.team[1], { from: 2 })] }));
  const all = Engine.compute(base);
  assert.deepStrictEqual(late.months.map((m) => m.payouts[1].total), [0, 0, 350]);      // 10% of 3000 + 50 flat, only from month 3
  assert.deepStrictEqual(all.months.map((m) => m.payouts[1].total), [50, 250, 350]);
  assert.deepStrictEqual(late.months.map((m) => m.recouped), all.months.map((m) => m.recouped));
  assert.deepStrictEqual(late.months.map((m) => m.payouts[0].total), [100, 200, 300]);  // Ana, from the start, unchanged
  assert.deepStrictEqual(late.months.map((m) => m.payouts[1].joined), [false, false, true]);
  assert.strictEqual(late.totals.allPerPerson[1], 350);
});

test('engine: without "from" nothing changes (the free calculator)', () => {
  const x = Engine.exampleInput();
  assert.deepStrictEqual(Engine.compute(x).totals, Engine.compute(Object.assign({}, x, { team: x.team.map((p) => Object.assign({ from: 0 }, p)) })).totals);
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-joined-'));
const db = open(path.join(tmp, 'j.db'));
const sid = studios.addStudio(db, 'Moth Games', 'lead@moth.example');
const game = db.prepare('SELECT * FROM games WHERE studio_id = ?').get(sid);
for (const [m, c] of [['2026-07', 100000], ['2026-08', 200000], ['2026-09', 300000]]) db.prepare('INSERT INTO revenue_months (game_id, studio_id, month, override_cents) VALUES (?, ?, ?, ?)').run(game.id, sid, m, c);

test('the Team form takes a joined month (or none), checks it, and records changes in words', () => {
  const ana = team.add(db, game, { name: 'Ana', email: 'ana@moth.example', share_pct: '10' });
  const ben = team.add(db, game, { name: 'Ben', email: 'ben@moth.example', share_pct: '10', joined: '2026-08', flat: '20', flat_when: 'once' });
  assert.match(ben.detail, /joined 2026-08/);
  assert.strictEqual(team.get(db, sid, ana.id).joined, null);
  assert.strictEqual(team.get(db, sid, ben.id).joined, '2026-08');
  assert.throws(() => team.add(db, game, { name: 'Cleo', joined: '2026-13' }), /must look like 2026-03/);
  assert.throws(() => team.add(db, game, { name: 'Cleo', joined: 'August' }), /must look like 2026-03/);
  const ch = team.update(db, team.get(db, sid, ana.id), { name: 'Ana', email: 'ana@moth.example', share_pct: '10', joined: '2026-07-15' });
  assert.deepStrictEqual(ch, ['joined (from the start) → 2026-07']);
  team.update(db, team.get(db, sid, ana.id), { name: 'Ana', email: 'ana@moth.example', share_pct: '10', joined: '' });
  assert.strictEqual(team.get(db, sid, ana.id).joined, null);
});

test('payouts: no statement before the month someone joins; the one-time fee shows on their first statement', async () => {
  const c = payouts.calc(db, game);
  assert.deepStrictEqual(c.joinIndex, [0, 1]);
  const jul = payouts.monthView(db, game, '2026-07'), aug = payouts.monthView(db, game, '2026-08');
  assert.strictEqual(jul.people[1].notYet, true);
  assert.strictEqual(jul.people[1].statement.total, 0);
  assert.strictEqual(aug.people[1].notYet, false);
  assert.strictEqual(aug.people[1].statement.total, 20000);       // 10% of 2,000.00
  assert.strictEqual(aug.people[1].statement.upfront, 2000);      // the one-time fee, on the first statement
  assert.strictEqual(jul.people[1].statement.upfront, 0);
  const sent = [];
  const out = await payouts.sendMonth(db, Buffer.alloc(32, 1), game, '2026-07', { baseUrl: 'http://x', studio: { name: 'Moth Games', email: 'lead@moth.example' }, send: async (m) => sent.push(m.to) });
  assert.deepStrictEqual(sent, ['ana@moth.example']);
  assert.strictEqual(out.sent.length, 1);
});

test('pages: "Joins Aug 2026" on the month page, a dash on the overview, and the field on the Team page', () => {
  const v = payouts.monthView(db, game, '2026-07');
  const h = pages.monthPage({ studio: { name: 'Moth Games', email: 'lead@moth.example', role: 'owner' }, csrf: 'x', view: v, today: '2026-12-05', games: [game] });
  assert.match(h, /<span class="pill">Joins Aug(ust)? 2026<\/span>/);
  assert.match(h, /Not on the team yet/);
  assert.doesNotMatch(h, /Ben, ben@moth\.example/);           // not in the send list
  const o = pages.payoutsPage({ studio: { name: 'Moth Games', role: 'owner' }, csrf: 'x', calc: payouts.calc(db, game), sent: {}, games: [game] });
  assert.match(o, /title="Not on the team yet">—/);
  const t = pages.teamPage({ studio: { name: 'Moth Games', role: 'owner' }, csrf: 'x', members: team.list(db, game.id), settings: payouts.calc(db, game).settings, links: {}, game, games: [game] });
  assert.match(t, /name="joined\.\d+" value="2026-08"/);
  assert.match(t, /Joined \(month, empty = from the start\)/);
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + String(e.stack || e).split('\n').slice(0, 3).join('\n     ')); }
  }
  db.close();
  console.log('joined tests: ' + (tests.length - failed) + ' of ' + tests.length + ' passed');
  process.exit(failed ? 1 : 0);
})();
