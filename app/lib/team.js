'use strict';
/*
 * The people a studio pays, their rev-share terms, and the private link each one gets to their own statements.
 * Every query is scoped to the studio, so one studio can never read or change another's people.
 */
const crypto = require('node:crypto');
const { now } = require('./db');
const { encrypt, decrypt } = require('./secret');
const { num } = require('./revenue');

const MAX_MEMBERS = 50;
const EMAIL = /^[^@\s<>"]{1,64}@[^@\s<>"]{1,255}\.[A-Za-z]{2,}$/;
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

function list(db, studioId) {
  return db.prepare('SELECT * FROM team_members WHERE studio_id = ? ORDER BY id').all(studioId);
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
  const cap = num(f.cap, { min: 0, max: 1e10 });
  const flat = num(f.flat, { min: 0, max: 1e10 });
  return {
    name, role: String(f.role || '').trim().slice(0, 80), email, share_pct: share, starts,
    cap_cents: cap == null ? null : Math.round(cap * 100), flat_cents: flat == null || flat === 0 ? null : Math.round(flat * 100), flat_when: flatWhen
  };
}

function add(db, studioId, f) {
  const v = fields(f);
  if (db.prepare('SELECT COUNT(*) AS n FROM team_members WHERE studio_id = ?').get(studioId).n >= MAX_MEMBERS) throw new Error('A team can have up to ' + MAX_MEMBERS + ' people.');
  const r = db.prepare(`INSERT INTO team_members (studio_id, name, role, email, share_pct, starts, cap_cents, flat_cents, flat_when, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(studioId, v.name, v.role, v.email, v.share_pct, v.starts, v.cap_cents, v.flat_cents, v.flat_when, now());
  return Number(r.lastInsertRowid);
}

function update(db, studioId, id, f) {
  const v = fields(f);
  const r = db.prepare(`UPDATE team_members SET name = ?, role = ?, email = ?, share_pct = ?, starts = ?, cap_cents = ?, flat_cents = ?, flat_when = ?
    WHERE studio_id = ? AND id = ?`).run(v.name, v.role, v.email, v.share_pct, v.starts, v.cap_cents, v.flat_cents, v.flat_when, studioId, Number(id));
  if (!r.changes) throw new Error('That person isn\'t on your team.');
}

/** Removes a person, their sent statements and their link. */
function remove(db, studioId, id) {
  return Number(db.prepare('DELETE FROM team_members WHERE studio_id = ? AND id = ?').run(studioId, Number(id)).changes);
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

module.exports = { list, get, add, update, remove, linkToken, newLink, byLink, MAX_MEMBERS };
