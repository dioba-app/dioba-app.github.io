'use strict';
/*
 * Self-serve sign-up at dioba.app/signup. Someone gives a studio name and an email; Dioba emails a link that works
 * once, for an hour. Opening it (and pressing the button) creates the studio with them as its owner and logs them in.
 * Until then nothing is created, so a mistyped or someone else's address never gets an account.
 *
 * An email that already has a login gets an ordinary login link instead, and the page says the same either way,
 * so nobody can find out which addresses have accounts.
 */
const crypto = require('node:crypto');
const { now } = require('./db');
const studios = require('./studios');
const auth = require('./auth');
const history = require('./history');

const MINUTES = 60;
const EMAIL = /^[^@\s<>"]{1,64}@[^@\s<>"]{1,255}\.[A-Za-z]{2,}$/;
const PLAN = /^(indie|studio|publisher):(monthly|yearly)$/;
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const iso = (ms) => new Date(ms).toISOString();

/** Reads and checks the sign-up form. Throws a message the visitor can act on. */
function check(f) {
  const name = String(f.studio_name || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  const email = String(f.email || '').trim().toLowerCase().slice(0, 254);
  if (!name) throw new Error('Give your studio a name. You can change it later.');
  if (!EMAIL.test(email)) throw new Error('That email address looks wrong.');
  if (/@demo\.invalid$/.test(email)) throw new Error('That email address looks wrong.');
  const plan = PLAN.test(String(f.plan || '')) ? String(f.plan) : null;
  return { name, email, plan };
}

/**
 * Starts a sign-up. Returns { kind: 'new', token } for a new address (the link creates the account), or
 * { kind: 'login', token } when the address already has a login (the link just logs in).
 */
/** An invite to someone else's studio that was never used: it doesn't count as having a login yet. */
const pendingInvite = (db, email) => db.prepare("SELECT * FROM studio_people WHERE email = ? AND role != 'owner' AND joined_at IS NULL").get(email) || null;

function start(db, f, nowMs = Date.now()) {
  const v = check(f);
  const existing = pendingInvite(db, v.email) ? null : auth.requestLogin(db, v.email, nowMs);
  if (existing) return Object.assign({ kind: 'login', token: existing.token }, v);
  db.prepare('DELETE FROM signup_tokens WHERE expires_at < ?').run(iso(nowMs));
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO signup_tokens (token_hash, email, studio_name, plan, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(hash(token), v.email, v.name, v.plan, iso(nowMs + MINUTES * 60000), now());
  return Object.assign({ kind: 'new', token }, v);
}

/**
 * Uses a sign-up link: creates the studio (or, if the address got a login meanwhile, just logs in) and returns
 * { cookie, studioId, email, plan, created }, or null for an unknown, used or expired link.
 */
function finish(db, token, nowMs = Date.now()) {
  if (!/^[A-Za-z0-9_-]{30,60}$/.test(String(token || ''))) return null;
  const row = db.prepare('SELECT * FROM signup_tokens WHERE token_hash = ?').get(hash(token));
  if (!row || row.used_at || row.expires_at < iso(nowMs)) return null;
  if (!db.prepare('UPDATE signup_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL').run(iso(nowMs), row.token_hash).changes) return null;
  let studioId, created = false;
  // Someone invited this address to their studio and it was never used. The person who owns the address chose to make
  // a studio of their own, so the unused invite is withdrawn (the inviting studio's History says so). Otherwise anyone
  // could stop an address from ever signing up by inviting it first.
  const pending = pendingInvite(db, row.email);
  if (pending) {
    db.prepare('DELETE FROM login_tokens WHERE person_id = ?').run(pending.id);
    db.prepare('DELETE FROM studio_people WHERE id = ?').run(pending.id);
    history.add(db, pending.studio_id, null, row.email, 'Invite withdrawn: ' + row.email, 'they signed up for a studio of their own before using the invite');
  }
  const known = db.prepare('SELECT studio_id FROM studio_people WHERE email = ?').get(row.email);
  if (known) studioId = known.studio_id;
  else { studioId = studios.addStudio(db, row.studio_name, row.email); created = true; }
  const p = db.prepare('SELECT id FROM studio_people WHERE studio_id = ? AND email = ?').get(studioId, row.email);
  const s = auth.consumeLogin(db, auth.linkFor(db, studioId, 1, nowMs, p && p.id), nowMs);
  return { cookie: s.cookie, studioId, email: row.email, name: row.studio_name, plan: row.plan, created };
}

module.exports = { check, start, finish, MINUTES };
