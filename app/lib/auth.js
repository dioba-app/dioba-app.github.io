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

/** Creates a one-time login link token for a studio's email. Returns null for unknown emails. */
function requestLogin(db, email, nowMs = Date.now()) {
  const st = db.prepare('SELECT id FROM studios WHERE email = ?').get(String(email || '').trim().toLowerCase());
  if (!st) return null;
  return { token: linkFor(db, st.id, LINK_MINUTES, nowMs), studioId: st.id };
}

/** A one-time login token for a studio, valid for the given minutes (an admin's invite or test link lasts longer). */
function linkFor(db, studioId, minutes = LINK_MINUTES, nowMs = Date.now()) {
  db.prepare('DELETE FROM login_tokens WHERE expires_at < ?').run(iso(nowMs));
  const t = token();
  db.prepare('INSERT INTO login_tokens (token_hash, studio_id, expires_at) VALUES (?, ?, ?)').run(hash(t), studioId, iso(nowMs + minutes * 60000));
  return t;
}

/** Uses a login token once and opens a session. Returns { cookie, studioId } or null. */
function consumeLogin(db, t, nowMs = Date.now()) {
  const row = db.prepare('SELECT * FROM login_tokens WHERE token_hash = ?').get(hash(t));
  if (!row || row.used_at || row.expires_at < iso(nowMs)) return null;
  const used = db.prepare('UPDATE login_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL').run(iso(nowMs), row.token_hash);
  if (!used.changes) return null;
  const cookie = token();
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(iso(nowMs));
  db.prepare('INSERT INTO sessions (session_hash, studio_id, csrf, created_at, expires_at, seen_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(hash(cookie), row.studio_id, token(), iso(nowMs), iso(nowMs + SESSION_DAYS * 86400000), iso(nowMs));
  return { cookie, studioId: row.studio_id };
}

/** The session for a cookie value, or null. Expired and idle sessions are deleted. */
function session(db, cookie, nowMs = Date.now()) {
  if (!cookie) return null;
  const h = hash(cookie);
  const s = db.prepare('SELECT studio_id, csrf, created_at, expires_at, seen_at FROM sessions WHERE session_hash = ?').get(h);
  if (!s) return null;
  const last = Date.parse(s.seen_at || s.created_at);
  if (s.expires_at < iso(nowMs) || last < nowMs - IDLE_DAYS * 86400000) {
    db.prepare('DELETE FROM sessions WHERE session_hash = ?').run(h);
    return null;
  }
  if (last < nowMs - 3600000) db.prepare('UPDATE sessions SET seen_at = ? WHERE session_hash = ?').run(iso(nowMs), h);
  return { studioId: s.studio_id, csrf: s.csrf };
}

function logout(db, cookie) {
  if (cookie) db.prepare('DELETE FROM sessions WHERE session_hash = ?').run(hash(cookie));
}

module.exports = { requestLogin, linkFor, consumeLogin, session, logout, LINK_MINUTES, SESSION_DAYS, IDLE_DAYS };
