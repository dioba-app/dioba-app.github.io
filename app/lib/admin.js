'use strict';
/*
 * The admin page (/studio/admin): Dioba's own people add beta and test accounts, fill a test account with
 * sample data, get a login link for it, and delete accounts. Only studios with is_admin = 1 can use it
 * (set on the server with: dioba-app make-admin you@example.com). Every action is written to admin_events.
 */
const { tx, now } = require('./db');
const studios = require('./studios');
const games = require('./games');
const team = require('./team');
const history = require('./history');

const INVITE_HOURS = 72;          // an emailed invite's login link
const TEST_LINK_MINUTES = 60;     // a login link shown on the admin page

/** Addresses that can't receive email: made-up test addresses. Nothing is emailed to them. */
const noMail = (email) => /@(example\.(com|org|net)|[^@]*\.(test|invalid|example|localhost))$/i.test(String(email || ''));

function isAdmin(db, studioId) {
  return !!db.prepare('SELECT 1 FROM studios WHERE id = ? AND is_admin = 1').get(studioId);
}

/** Every account with what it has done so far, newest first. */
function list(db) {
  return db.prepare(`SELECT st.id, st.name, st.email, st.created_at, st.is_admin, st.is_test, k.key_hint, s.last_ok_at, s.last_error,
      (SELECT COUNT(*) FROM games WHERE studio_id = st.id) AS games,
      (SELECT COUNT(*) FROM team_members WHERE studio_id = st.id) AS people,
      (SELECT COUNT(*) FROM statements WHERE studio_id = st.id) AS statements,
      (SELECT MAX(created_at) FROM sessions WHERE studio_id = st.id) AS last_login
    FROM studios st LEFT JOIN steam_keys k ON k.studio_id = st.id LEFT JOIN sync_state s ON s.studio_id = st.id ORDER BY st.id DESC`).all();
}

function get(db, id) {
  return db.prepare('SELECT * FROM studios WHERE id = ?').get(Number(id)) || null;
}

/**
 * Adds an account. A test account without an email gets a made-up one (test-N@example.com), which can only
 * be opened with a login link from the admin page.
 */
function add(db, f) {
  const test = !!f.test;
  let email = String(f.email || '').trim().toLowerCase();
  if (!email && test) {
    const n = db.prepare("SELECT COUNT(*) AS c FROM studios WHERE email LIKE 'test-%@example.com'").get().c + 1;
    email = 'test-' + n + '-' + Date.now().toString(36).slice(-4) + '@example.com';
  }
  if (db.prepare('SELECT 1 FROM studios WHERE email = ?').get(email)) throw new Error('There is already an account for ' + email + '.');
  const id = studios.addStudio(db, f.name, email);
  if (test) db.prepare('UPDATE studios SET is_test = 1 WHERE id = ?').run(id);
  return get(db, id);
}

function lastMonths(n, from = new Date()) {
  const out = [];
  let y = from.getUTCFullYear(), m = from.getUTCMonth();     // m is last month (0-based this month = 1-based last month)
  for (let i = 0; i < n; i++) {
    if (m === 0) { y--; m = 12; }
    out.unshift(y + '-' + String(m).padStart(2, '0'));
    m--;
  }
  return out;
}

/**
 * Fills an account with a sample game: six months of revenue, an amount to recoup and three people with
 * different deals. The people's statements go to peopleEmail (the admin), so sending them can be tried for real.
 */
function sampleData(db, studioId, peopleEmail, from = new Date()) {
  return tx(db, () => {
    const game = games.list(db, studioId)[0];
    db.prepare("UPDATE games SET name = 'Sample game', advance_cents = 800000 WHERE id = ?").run(game.id);
    const amounts = [4200, 6850.5, 3100, 2475.25, 1890, 2230];
    lastMonths(6, from).forEach((month, i) => db.prepare(`INSERT INTO revenue_months (game_id, studio_id, month, override_cents) VALUES (?,?,?,?)
      ON CONFLICT(game_id, month) DO UPDATE SET override_cents = excluded.override_cents`).run(game.id, studioId, month, Math.round(amounts[i] * 100)));
    const g = games.get(db, studioId, game.id);
    const email = noMail(peopleEmail) ? '' : peopleEmail;
    team.add(db, g, { name: 'Ana (sample)', role: 'Artist', email, share_pct: '10', starts: 'first' });
    team.add(db, g, { name: 'Ben (sample)', role: 'Composer', email, share_pct: '5', starts: 'after', cap: '3000' });
    team.add(db, g, { name: 'Cleo (sample)', role: 'Writer', email, share_pct: '0', flat: '500', flat_when: 'once' });
    history.add(db, studioId, game.id, 'Dioba', 'Sample data added', '6 months of revenue, 8,000.00 to recoup, 3 people');
    return game.id;
  });
}

function remove(db, id) {
  return studios.deleteStudio(db, Number(id));
}

/** Deletes every test account. Returns how many. */
function removeTests(db) {
  return Number(db.prepare('DELETE FROM studios WHERE is_test = 1 AND is_admin = 0').run().changes);
}

/** Gives or takes away admin rights (from the command line only). */
function setAdmin(db, email, on = true) {
  return Number(db.prepare('UPDATE studios SET is_admin = ? WHERE email = ?').run(on ? 1 : 0, String(email || '').trim().toLowerCase()).changes);
}

function log(db, who, what) {
  db.prepare('INSERT INTO admin_events (at, who, what) VALUES (?, ?, ?)').run(now(), who, String(what).slice(0, 300));
}

function events(db, limit = 30) {
  return db.prepare('SELECT * FROM admin_events ORDER BY id DESC LIMIT ?').all(limit);
}

module.exports = { isAdmin, list, get, add, sampleData, remove, removeTests, setAdmin, log, events, noMail, lastMonths, INVITE_HOURS, TEST_LINK_MINUTES };
