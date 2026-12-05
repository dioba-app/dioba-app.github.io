'use strict';
/*
 * The people a game pays, their rev-share terms, and the private link each one gets to their own statements.
 * Every query is scoped to the studio, so one studio can never read or change another's people.
 */
const crypto = require('node:crypto');
const { now } = require('./db');
const { encrypt, decrypt } = require('./secret');
const { num } = require('./revenue');

const MAX_MEMBERS = 50;
const EMAIL = /^[^@\s<>"]{1,64}@[^@\s<>"]{1,255}\.[A-Za-z]{2,}$/;
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

function list(db, gameId) {
  return db.prepare('SELECT * FROM team_members WHERE game_id = ? ORDER BY id').all(Number(gameId));
}

function get(db, studioId, id) {
  return db.prepare('SELECT * FROM team_members WHERE studio_id = ? AND id = ?').get(studioId, Number(id)) || null;
}

/** Reads and checks a member form. Throws with a message the studio can act on. */
function fields(f) {
  const name = String(f.name || '').trim().slice(0, 80);
  if (!name) throw new Error('Give the person a name.');
  const email = String(f.email || '').trim().toLowerCase().slice(0, 254);
  if (email && !EMAIL.test(email)) throw new Error('The email for ' + name + ' looks wrong.');
  const starts = f.starts === 'after' ? 'after' : 'first';
  const flatWhen = f.flat_when === 'monthly' ? 'monthly' : 'once';
  const share = num(f.share_pct, { min: 0, max: 100 }) ?? 0;
  const cap = num(f.cap, { min: 0, max: 1e10, money: true });
  const flat = num(f.flat, { min: 0, max: 1e10, money: true });
  const joined = String(f.joined || '').trim().slice(0, 7);
  if (joined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(joined)) throw new Error('The month ' + name + ' joined must look like 2026-03.');
  return {
    name, role: String(f.role || '').trim().slice(0, 80), email, share_pct: share, starts,
    cap_cents: cap == null ? null : Math.round(cap * 100), flat_cents: flat == null || flat === 0 ? null : Math.round(flat * 100), flat_when: flatWhen,
    joined: joined || null
  };
}

/** A person's terms in words, for the history. */
function describe(v) {
  return [v.role, v.email || 'no email', v.share_pct + '% of ' + (v.starts === 'after' ? 'revenue after recoupment' : 'all revenue'),
    v.cap_cents != null ? 'cap ' + (v.cap_cents / 100).toFixed(2) : '', v.flat_cents ? 'flat ' + (v.flat_cents / 100).toFixed(2) + (v.flat_when === 'monthly' ? ' every month' : ' once') : '', v.joined ? 'joined ' + v.joined : '']
    .filter(Boolean).join(', ');
}

function add(db, game, f) {
  const v = fields(f);
  if (db.prepare('SELECT COUNT(*) AS n FROM team_members WHERE game_id = ?').get(game.id).n >= MAX_MEMBERS) throw new Error('A game can have up to ' + MAX_MEMBERS + ' people.');
  const r = db.prepare(`INSERT INTO team_members (studio_id, game_id, name, role, email, share_pct, starts, cap_cents, flat_cents, flat_when, joined, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(game.studio_id, game.id, v.name, v.role, v.email, v.share_pct, v.starts, v.cap_cents, v.flat_cents, v.flat_when, v.joined, now());
  return { id: Number(r.lastInsertRowid), detail: describe(v) };
}

/** Saves a person's terms. Returns the list of what changed, for the history. */
function update(db, member, f) {
  const v = fields(f);
  db.prepare(`UPDATE team_members SET name = ?, role = ?, email = ?, share_pct = ?, starts = ?, cap_cents = ?, flat_cents = ?, flat_when = ?, joined = ?
    WHERE studio_id = ? AND id = ?`).run(v.name, v.role, v.email, v.share_pct, v.starts, v.cap_cents, v.flat_cents, v.flat_when, v.joined, member.studio_id, member.id);
  const label = { name: 'name', role: 'role', email: 'email', share_pct: 'share %', starts: 'share of', cap_cents: 'cap', flat_cents: 'flat pay', flat_when: 'flat pay is paid', joined: 'joined' };
  const show = (k, x) => x == null || x === '' ? (k === 'joined' ? '(from the start)' : '(none)') : /cents/.test(k) ? (x / 100).toFixed(2) : k === 'starts' ? (x === 'after' ? 'after recoupment' : 'all revenue') : String(x);
  return Object.keys(v).filter((k) => String(member[k] ?? '') !== String(v[k] ?? '')).map((k) => label[k] + ' ' + show(k, member[k]) + ' → ' + show(k, v[k]));
}

/*
 * The Team page saves everyone at once. Its fields are named "name.<id>", "share_pct.<id>", ... for each person,
 * "remove.<id>" to take someone off, and "name.new", ... for a person to add.
 */
const KEYS = ['name', 'role', 'email', 'share_pct', 'starts', 'cap', 'flat', 'flat_when', 'joined'];
const NEW_ROWS = ['new', 'new2', 'new3', 'new4', 'new5'];      // the empty rows for adding people
function rowOf(f, suffix) {
  const o = {};
  for (const k of KEYS) if (f[k + '.' + suffix] !== undefined) o[k] = f[k + '.' + suffix];
  return o;
}

/** Reads and checks the whole Team form. Changes nothing; throws a message naming the person if a row is wrong. */
function planAll(db, game, f) {
  const members = list(db, game.id);
  const removes = members.filter((m) => f['remove.' + m.id]);
  const updates = [];
  for (const m of members) {
    if (f['remove.' + m.id] || f['name.' + m.id] === undefined) continue;
    const raw = rowOf(f, m.id);
    if (!String(raw.name || '').trim()) throw new Error('Give ' + m.name + ' a name, or tick "Remove from the team".');
    fields(raw);
    updates.push({ member: m, raw });
  }
  const adds = [];
  for (const k of NEW_ROWS) {
    const nraw = rowOf(f, k);
    if (!['name', 'role', 'email', 'share_pct', 'cap', 'flat', 'joined'].some((x) => String(nraw[x] || '').trim())) continue;   // an empty row
    if (!String(nraw.name || '').trim()) throw new Error('Give each new person a name, or empty their row.');
    fields(nraw);
    adds.push(nraw);
  }
  if (members.length - removes.length + adds.length > MAX_MEMBERS) throw new Error('A game can have up to ' + MAX_MEMBERS + ' people.');
  return { removes, updates, adds };
}

/** Applies a checked Team form. Returns [what, detail] lines for the history. Run it inside a transaction. */
function applyAll(db, game, plan) {
  const lines = [];
  for (const m of plan.removes) { remove(db, m); lines.push(['Person removed: ' + m.name, 'with their sent statements and link']); }
  for (const u of plan.updates) {
    const changed = update(db, u.member, u.raw);
    if (changed.length) lines.push(['Person changed: ' + u.member.name, changed.join('; ')]);
  }
  for (const a of plan.adds) { const r = add(db, game, a); lines.push(['Person added: ' + String(a.name).trim().slice(0, 80), r.detail]); }
  return lines;
}

/** Removes a person, their sent statements and their link. */
function remove(db, member) {
  return Number(db.prepare('DELETE FROM team_members WHERE studio_id = ? AND id = ?').run(member.studio_id, member.id).changes);
}

/** The person's private link token, created the first time it's needed. */
function linkToken(db, secret, member) {
  if (member.link_enc) return decrypt(secret, member.link_enc, 'member:' + member.id);
  return newLink(db, secret, member);
}

/** A new private link; the old one stops working. */
function newLink(db, secret, member) {
  const t = crypto.randomBytes(24).toString('base64url');
  db.prepare('UPDATE team_members SET link_hash = ?, link_enc = ? WHERE id = ? AND studio_id = ?')
    .run(hash(t), encrypt(secret, t, 'member:' + member.id), member.id, member.studio_id);
  return t;
}

/** The person a private link belongs to, or null. */
function byLink(db, token) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(String(token || ''))) return null;
  return db.prepare('SELECT * FROM team_members WHERE link_hash = ?').get(hash(token)) || null;
}

module.exports = { list, get, add, update, remove, planAll, applyAll, linkToken, newLink, byLink, describe, MAX_MEMBERS };
