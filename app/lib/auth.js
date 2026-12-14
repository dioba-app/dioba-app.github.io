'use strict';
/*
 * Email login links and sessions. No passwords.
 * Tokens and session IDs are random and stored only as SHA-256 hashes, so a copy of the database
 * can't be used to log in.
 */
const crypto = require('node:crypto');

const LINK_MINUTES = 15;
const SESSION_DAYS = 30;     // a session ends 30 days after login at the latest
const IDLE_DAYS = 7;         // and after 7 days without use
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const token = () => crypto.randomBytes(32).toString('base64url');
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Creates a one-time login link token for a person's email (any person of any studio). Returns null for unknown emails. */
function requestLogin(db, email, nowMs = Date.now()) {
  const p = db.prepare('SELECT id, studio_id FROM studio_people WHERE email = ?').get(String(email || '').trim().toLowerCase());
  if (!p) return null;
  return { token: linkFor(db, p.studio_id, LINK_MINUTES, nowMs, p.id), studioId: p.studio_id };
}

const ownerId = (db, studioId) => (db.prepare("SELECT id FROM studio_people WHERE studio_id = ? AND role = 'owner' ORDER BY id LIMIT 1").get(studioId) || {}).id || null;

/**
 * A one-time login token for one person of a studio (the owner unless personId is given), valid for the given minutes
 * (an invite or an admin's test link lasts longer).
 */
function linkFor(db, studioId, minutes = LINK_MINUTES, nowMs = Date.now(), personId = ownerId(db, studioId)) {
  db.prepare('DELETE FROM login_tokens WHERE expires_at < ?').run(iso(nowMs));
  const t = token();
  db.prepare('INSERT INTO login_tokens (token_hash, studio_id, person_id, expires_at) VALUES (?, ?, ?, ?)').run(hash(t), studioId, personId, iso(nowMs + minutes * 60000));
  return t;
}

/** Uses a login token once and opens a session. Returns { cookie, studioId } or null. */
function consumeLogin(db, t, nowMs = Date.now()) {
  const row = db.prepare('SELECT * FROM login_tokens WHERE token_hash = ?').get(hash(t));
  if (!row || row.used_at || row.expires_at < iso(nowMs)) return null;
  const used = db.prepare('UPDATE login_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL').run(iso(nowMs), row.token_hash);
  if (!used.changes) return null;
  const cookie = token();
  if (row.person_id) db.prepare('UPDATE studio_people SET joined_at = ? WHERE id = ? AND joined_at IS NULL').run(iso(nowMs), row.person_id);
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(iso(nowMs));
  db.prepare('INSERT INTO sessions (session_hash, studio_id, person_id, csrf, created_at, expires_at, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(hash(cookie), row.studio_id, row.person_id || ownerId(db, row.studio_id), token(), iso(nowMs), iso(nowMs + SESSION_DAYS * 86400000), iso(nowMs));
  return { cookie, studioId: row.studio_id };
}

/** The session for a cookie value, or null. Expired and idle sessions are deleted. */
function session(db, cookie, nowMs = Date.now()) {
  if (!cookie) return null;
  const h = hash(cookie);
  const s = db.prepare(`SELECT s.studio_id, s.csrf, s.created_at, s.expires_at, s.seen_at, s.person_id, p.id AS pid FROM sessions s
    LEFT JOIN studio_people p ON p.id = s.person_id AND p.studio_id = s.studio_id WHERE s.session_hash = ?`).get(h);
  if (!s) return null;
  const last = Date.parse(s.seen_at || s.created_at);
  // A session of someone who was removed from the studio ends at once (never falls back to another person)
  if (s.expires_at < iso(nowMs) || last < nowMs - IDLE_DAYS * 86400000 || (s.person_id != null && s.pid == null)) {
    db.prepare('DELETE FROM sessions WHERE session_hash = ?').run(h);
    return null;
  }
  if (last < nowMs - 3600000) db.prepare('UPDATE sessions SET seen_at = ? WHERE session_hash = ?').run(iso(nowMs), h);
  return { studioId: s.studio_id, csrf: s.csrf, personId: s.person_id || ownerId(db, s.studio_id) };
}

function logout(db, cookie) {
  if (cookie) db.prepare('DELETE FROM sessions WHERE session_hash = ?').run(hash(cookie));
}

module.exports = { requestLogin, linkFor, consumeLogin, session, logout, LINK_MINUTES, SESSION_DAYS, IDLE_DAYS };
