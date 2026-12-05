'use strict';
/*
 * The public demo (dioba.app/studio/demo). Each visitor gets their own throwaway studio with a sample game, filled
 * in like a real one: six months of revenue, an amount to recoup and three people with different deals. They can
 * change anything. Nothing is emailed (statements are marked sent without leaving the server), Steam can't be
 * connected, and the studio deletes itself after DEMO_HOURS. Demos are also test accounts on the admin page.
 */
const crypto = require('node:crypto');
const studios = require('./studios');
const admin = require('./admin');

const DEMO_HOURS = 24;
const MAX_DEMOS = 500;          // live demos at once; more means someone is scripting it
const DOMAIN = 'demo.invalid';  // a reserved domain: no email can ever be delivered there

const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const isDemo = (studio) => !!(studio && studio.demo_until);
const isDemoEmail = (email) => String(email || '').toLowerCase().endsWith('@' + DOMAIN);

/** Deletes demos whose time is up. Returns how many. */
function cleanup(db, nowMs = Date.now()) {
  return Number(db.prepare('DELETE FROM studios WHERE demo_until IS NOT NULL AND demo_until < ?').run(iso(nowMs)).changes);
}

/** Makes a new demo studio and returns its id. */
function create(db, nowMs = Date.now()) {
  cleanup(db, nowMs);
  if (db.prepare('SELECT COUNT(*) AS n FROM studios WHERE demo_until IS NOT NULL').get().n >= MAX_DEMOS) {
    throw new Error('The demo is very busy right now. Please try again in a while.');
  }
  const id = studios.addStudio(db, 'Demo Studio', 'demo-' + crypto.randomBytes(6).toString('hex') + '@' + DOMAIN);
  db.prepare('UPDATE studios SET is_test = 1, demo_until = ? WHERE id = ?').run(iso(nowMs + DEMO_HOURS * 3600000), id);
  admin.sampleData(db, id, '', new Date(nowMs));
  db.prepare("UPDATE games SET name = 'Moonlit Harbor' WHERE studio_id = ?").run(id);
  // The sample people get example.com addresses, so sending statements can be tried (a demo never emails anyone)
  // (and plain names: in a demo the whole studio is a sample)
  for (const m of db.prepare('SELECT id, name FROM team_members WHERE studio_id = ?').all(id)) {
    const name = m.name.replace(/ \(sample\)$/, '');
    db.prepare('UPDATE team_members SET name = ?, email = ? WHERE id = ?').run(name, name.split(/\s/)[0].toLowerCase() + '@example.com', m.id);
  }
  return id;
}

/** "in 23 hours", "in 40 minutes": how long a demo has left. */
function timeLeft(studio, nowMs = Date.now()) {
  const min = Math.max(0, Math.round((Date.parse(studio.demo_until) - nowMs) / 60000));
  return min >= 90 ? 'in ' + Math.round(min / 60) + ' hours' : 'in ' + min + ' minutes';
}

module.exports = { create, cleanup, isDemo, isDemoEmail, timeLeft, DEMO_HOURS, MAX_DEMOS };
